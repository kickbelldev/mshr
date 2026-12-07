import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

/**
 * 터미널 어댑터: 대화형 에이전트 세션을 띄우고, 입력을 넣고, 화면을 읽고, 살아 있는지 본다.
 * tmux는 내장. 다른 터미널(cmux, herdr, orca 등)은 `@mshr/term-<name>` 패키지가 기본 내보내기로 이 인터페이스를 구현한다.
 */
export interface TerminalAdapter {
  readonly name: string;
  /** 새 세션(창/패널)에서 command를 실행하고, 이후 호출에 쓸 대상 id를 돌려준다. */
  spawn(opts: SpawnOptions): string;
  /** 한 줄을 입력하고 Enter를 보낸다. */
  send(target: string, text: string): void;
  /** 화면(스크롤백 포함 마지막 lines줄) 텍스트. */
  read(target: string, lines?: number): string;
  alive(target: string): boolean;
  /**
   * 선택: 세션이 지금 무엇을 하는지 터미널이나 앱이 직접 알려 줄 때 구현한다 (herdr 상태 보고, T3 Code 스레드 상태).
   * 없거나 undefined면 msh는 alive()와 화면 읽기로 짐작한다.
   */
  status?(target: string): SessionStatus | undefined;
  close(target: string): void;
  /** 사람이 세션을 보려면 무엇을 하면 되는지. */
  attachHint(group: string): string;
}

/**
 * working: 에이전트가 턴을 진행 중 (깨우지 않는다). idle: 입력을 받을 수 있다.
 * waiting: 사람의 답(권한 승인, 질문)을 기다린다. exited: 세션이 끝났다.
 */
export type SessionState = "working" | "idle" | "waiting" | "exited";

export interface SessionStatus {
  state: SessionState;
  /** waiting일 때 무엇을 기다리는지 (msh org에 보인다). */
  detail?: string;
}

export interface SpawnOptions {
  /** 세션들을 묶는 이름 (tmux에서는 tmux 세션 이름). */
  group: string;
  /** 이 세션의 이름 (tmux 창 이름). */
  name: string;
  cwd: string;
  command: string;
  env: Record<string, string>;
  unsetEnv?: readonly string[];
}

const tmux = (args: string[], input?: string): string =>
  execFileSync("tmux", args, { encoding: "utf8", stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], input });

export const tmuxAdapter: TerminalAdapter = {
  name: "tmux",
  spawn({ group, name, cwd, command, env, unsetEnv }) {
    const envArgs = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
    let exists = true;
    try {
      tmux(["has-session", "-t", `=${group}`]);
    } catch {
      exists = false;
    }
    const base = exists
      ? ["new-window", "-d", "-t", `=${group}:`, "-n", name]
      : ["new-session", "-d", "-s", group, "-n", name, "-x", "200", "-y", "50"];
    // 셸 시작 파일이 PATH를 새로 짜는 환경이 있다 (-e로 준 PATH가 사라져 멤버가 msh를 못 찾는다). 명령 앞에서 다시 정한다.
    const run = env.PATH ? `export PATH=${shellQuote(env.PATH)}; ${command}` : command;
    return tmux([...base, "-P", "-F", "#{pane_id}", "-c", cwd, ...envArgs, unsetPrefix(unsetEnv) + run]).trim();
  },
  send(target, text) {
    tmux(["send-keys", "-t", target, "-l", text]);
    // 같은 호출에 Enter를 붙이면 일부 TUI가 붙여넣기 안의 줄바꿈으로 받는다.
    execFileSync("sleep", ["0.3"]);
    tmux(["send-keys", "-t", target, "Enter"]);
  },
  read(target, lines = 200) {
    return tmux(["capture-pane", "-p", "-J", "-t", target, "-S", `-${lines}`]);
  },
  alive(target) {
    try {
      return tmux(["display-message", "-p", "-t", target, "#{pane_dead}"]).trim() === "0";
    } catch (e) {
      // 창이 없거나 서버가 없을 때만 죽은 것으로 본다. 소켓에 닿지 못하는 경우(샌드박스 안 등)는 알 수 없으니 살아 있다고 둔다.
      const err = String((e as { stderr?: unknown }).stderr ?? e);
      return !/can't find|no server running|no such (session|window|pane)/i.test(err);
    }
  },
  close(target) {
    try {
      tmux(["kill-pane", "-t", target]);
    } catch {
      // 이미 없음
    }
  },
  attachHint(group) {
    return `tmux attach -t ${group}`;
  },
};

/** 이름으로 어댑터를 찾는다. tmux 외에는 @mshr/term-<name> 패키지를 불러온다. */
export async function loadAdapter(name: string): Promise<TerminalAdapter> {
  if (name === "tmux") return tmuxAdapter;
  // 패키지 이름(@mshr/term-<name>) 또는 어댑터 모듈 파일 경로 (직접 만든 어댑터).
  const file = name.startsWith(".") || isAbsolute(name);
  const spec = file ? pathToFileURL(resolve(name)).href : `@mshr/term-${name}`;
  const mod = (await import(spec)) as { default?: TerminalAdapter };
  if (!mod.default) throw new Error(`${spec} has no default export`);
  return mod.default;
}

// ---- 어댑터 작성용 도우미 (@mshr/term-* 패키지가 쓴다) ----

/** POSIX 셸용 작은따옴표 인용. */
export function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./:=@%+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

function unsetPrefix(keys?: readonly string[]): string {
  return keys?.length ? `unset ${keys.map(shellQuote).join(" ")}; ` : "";
}

/** cwd와 env를 명령줄 자체에 담는다 (env를 넘길 수 없는 터미널용). */
// 대화형 셸에 입력되는 줄이라, `env K=V cmd`로 쓰면 셸이 cmd 안의 $K나 $(..)를 env가 적용되기 전에 풀어 버린다
// (예: "$(cat "$MSHR_BOOT_FILE")"가 빈 문자열이 된다). 그래서 변수가 있으면 cmd를 sh -c 안에서 실행한다.
// 그러므로 --agent 문자열은 POSIX sh 문법이어야 한다 (bash/zsh 전용인 <(..), $(<f)는 안 된다).
export function commandLine(opts: Pick<SpawnOptions, "cwd" | "env" | "unsetEnv" | "command">): string {
  const env = Object.entries(opts.env).map(([k, v]) => `${k}=${shellQuote(v)}`);
  const unset = unsetPrefix(opts.unsetEnv);
  const run = env.length || unset ? ["env", ...env, "sh", "-c", shellQuote(unset + opts.command)].join(" ") : opts.command;
  return `cd ${shellQuote(opts.cwd)} && ${run}`;
}

/** 외부 CLI를 실행하고 stdout을 돌려준다. */
export function runTool(bin: string, args: string[]): string {
  return execFileSync(bin, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
}

/** JSON 응답에서 id처럼 생긴 값을 찾는다 (응답 모양이 문서화되지 않은 도구용). keys 순서대로, 깊이 우선. */
export function findField(value: unknown, keys: string[]): string | undefined {
  for (const key of keys) {
    const found = (function walk(v: unknown): string | undefined {
      if (Array.isArray(v)) {
        for (const x of v) {
          const r = walk(x);
          if (r) return r;
        }
      } else if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        const direct = o[key];
        if (typeof direct === "string" || typeof direct === "number") return String(direct);
        for (const x of Object.values(o)) {
          const r = walk(x);
          if (r) return r;
        }
      }
      return undefined;
    })(value);
    if (found) return found;
  }
  return undefined;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
