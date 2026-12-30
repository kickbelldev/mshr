/**
 * 셸 명령이 쓰겠다고 적은 파일(절대 경로). 명령은 무엇을 고쳤는지 알려 주지 않으므로, 쓰는 자리에 이름이 그대로 적힌 것만 찾는다.
 * 정말 바뀌었는지는 여기서 모른다. 부르는 쪽이 실제로 바뀐 파일과 견준다. 스크립트가 안에서 고친 것과 변수나 글롭으로 가리킨 것은 찾지 않는다.
 */
import { basename, resolve } from "node:path";

/** 말 하나. text가 없으면 셸이 풀어야 아는 말이다($X, *.ts). */
interface Word { text?: string }
type Token = { word: Word } | { op: string };

/** 셸 문법에서 이 일에 필요한 만큼만: 따옴표, 이스케이프, 주석, 연산자, heredoc. */
function tokensOf(command: string): Token[] {
  const tokens: Token[] = [];
  /** 다음 줄부터 오는 heredoc들의 끝 */
  let docs: { end: string; tabs: boolean }[] = [];
  let i = 0;
  const word = (): Word => {
    let text = "", known = true;
    while (i < command.length && !/[\s;&|<>()]/.test(command[i]!)) {
      const c = command[i++]!;
      if (c === "\\") {
        const next = command[i++] ?? "";
        if (next !== "\n") text += next;
      } else if (c === "'") {
        const end = command.indexOf("'", i);
        if (end < 0) return i = command.length, {};
        text += command.slice(i, end);
        i = end + 1;
      } else if (c === '"') {
        for (; i < command.length && command[i] !== '"'; i++) {
          if (/[$`]/.test(command[i]!)) known = false;
          if (command[i] === "\\" && /["\\$`\n]/.test(command[i + 1] ?? "")) i++;
          text += command[i];
        }
        i++;
      } else {
        if (/[$`*?[]/.test(c) || (c === "{" && /\S/.test(command[i] ?? "")) || (c === "~" && !text)) known = false;
        text += c;
      }
    }
    return known ? { text } : {};
  };
  while (i < command.length) {
    const c = command[i]!;
    if (c === "\n") {
      i++;
      tokens.push({ op: ";" });
      for (const { end, tabs } of docs) {
        while (i < command.length) {
          const stop = command.indexOf("\n", i);
          const line = command.slice(i, stop < 0 ? undefined : stop);
          i = stop < 0 ? command.length : stop + 1;
          if ((tabs ? line.replace(/^\t+/, "") : line) === end) break;
        }
      }
      docs = [];
    } else if (/\s/.test(c)) i++;
    else if (c === "\\" && command[i + 1] === "\n") i += 2;
    else if (c === "#") while (i < command.length && command[i] !== "\n") i++;
    else {
      const op = /^(?:\d*(?:>>|>\||>&|<<<|<<-?|<>|<&|>|<)|&>>?|&&|\|\||\|&|[;&|()])/.exec(command.slice(i, i + 12))?.[0];
      if (!op) {
        tokens.push({ word: word() });
        continue;
      }
      i += op.length;
      if (/^\d*<<-?$/.test(op)) {
        while (/[ \t]/.test(command[i] ?? "")) i++;
        docs.push({ end: word().text ?? "", tabs: op.endsWith("-") });
      } else tokens.push({ op: op.replace(/^\d+/, "") });
    }
  }
  return tokens;
}

const plain = (args: Word[]) => args.filter(({ text }) => !text?.startsWith("-"));
/** 옮기거나 베낀 곳. 폴더로 옮겼으면 그 안의 같은 이름이다. */
const into = (args: Word[]): Word[] => {
  const [to, ...from] = plain(args).reverse();
  return to ? [to, ...from.map(({ text }) => (text && to.text ? { text: `${to.text}/${basename(text)}` } : {}))] : [];
};
/** 쓰는 명령과, 그 명령이 쓰는 파일이 적힌 자리. sed의 식처럼 파일이 아닌 것도 섞이지만 바뀐 파일과 견줄 때 걸러진다. */
const WRITERS: Record<string, (args: Word[]) => Word[]> = {
  tee: plain, touch: plain, rm: plain, truncate: plain,
  mv: (args) => [...plain(args), ...into(args)],
  cp: into,
  sed: (args) => (args.some(({ text }) => /^(-[a-zA-Z]*i|--in-place)/.test(text ?? "")) ? plain(args) : []),
  perl: (args) => (args.some(({ text }) => /^-[a-zA-Z0-9]*i/.test(text ?? "")) ? plain(args) : []),
  git: ([sub, ...args]) => (sub?.text === "mv" || sub?.text === "rm" ? WRITERS[sub.text]!(args) : []),
};

/** cwd: 명령을 시작한 폴더. 모르면 undefined이고, 그때는 절대 경로만 찾는다. end: 끝난 폴더. */
export function writesIn(command: string, cwd: string | undefined): { files: string[]; end: string | undefined } {
  const found = new Set<string>();
  /** 지금 폴더. 어디로 옮겼는지 모르면 undefined. 괄호 안에서 옮긴 것은 나오면 되돌아간다. */
  let at = cwd;
  const outer: (string | undefined)[] = [];
  const wrote = ({ text }: Word) => {
    if (text && !text.startsWith("/dev/") && (at !== undefined || text.startsWith("/"))) found.add(resolve(at ?? "/", text));
  };
  let words: Word[] = [];
  const run = () => {
    // 앞에 붙은 변수(A=1 cmd)와, 다른 명령을 부르는 말은 건너뛴다.
    while (words.length && (/^\w+=/.test(words[0]!.text ?? "") || /^(sudo|command|time|then|do|else|!|\{)$/.test(words[0]!.text ?? ""))) words.shift();
    const [name, ...args] = words;
    words = [];
    if (name?.text === "cd") {
      const to = plain(args)[0];
      at = to?.text && (at !== undefined || to.text.startsWith("/")) ? resolve(at ?? "/", to.text) : undefined;
    } else if (name?.text && Object.hasOwn(WRITERS, basename(name.text))) WRITERS[basename(name.text)]!(args).forEach(wrote);
  };
  const tokens = tokensOf(command);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if ("word" in token) words.push(token.word);
    else if (/[<>]/.test(token.op)) {
      const next = tokens[i + 1];
      if (!next || !("word" in next)) continue;
      i++;
      // 2>&1은 파일이 아니다.
      if (token.op.includes(">") && !(token.op === ">&" && /^(\d+|-)$/.test(next.word.text ?? ""))) wrote(next.word);
    } else {
      run();
      if (token.op === "(") outer.push(at);
      if (token.op === ")") at = outer.pop();
    }
  }
  run();
  return { files: [...found], end: at };
}
