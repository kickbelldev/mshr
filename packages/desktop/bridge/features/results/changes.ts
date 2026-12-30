/**
 * 맡긴 일이 바꾼 코드. 맡길 때의 파일 내용을 Git 트리로 남겨 두고, 지금 내용이나 일이 끝났을 때의 내용과 견준다.
 * 그래서 커밋하지 않은 수정이 있던 폴더에서도 맡긴 뒤에 바뀐 것만 나오고, 도중에 커밋해도 달라지지 않는다.
 * 사용자의 인덱스, HEAD, 브랜치는 건드리지 않는다.
 * Git 저장소가 아닌 폴더의 내용은 따로 담아 두고 똑같이 견준다(folders.ts).
 *
 * 에이전트들이 한 폴더에서 함께 일하므로 내용만으로는 어느 태스크가 바꿨는지 알 수 없고, 그동안 사용자가 직접 고친 것도 들어간다.
 * 태스크는 에이전트의 기록(records.ts)에 있는 만큼만 파일과 잇는다(byTask).
 */
import { basename, dirname, join } from "node:path";
import { runGit, topOf } from "@mshr/core";
import { projectLabels } from "../../../../ui/app/format.js";
import { diffOf, type Diff } from "../../lib/diff.js";
import { readerOf, type Trees } from "../../entities/work/folders.js";
import { kindOf, type Kind } from "../../lib/kinds.js";
import { say } from "../../lib/words.js";

export interface Changed {
  path: string;
  /** 이름이 바뀌었으면 옛 이름 */
  from?: string;
  how: "added" | "deleted" | "changed" | "renamed";
  added: number; removed: number;
  /** 글이 아니라 줄로 보일 수 없다. */
  binary: boolean;
  /** 전과 후의 내용과 모드. 같으면 다시 읽을 것이 없다. */
  key: string;
}

type Env = NodeJS.ProcessEnv;
const HOW: Record<string, Changed["how"]> = { A: "added", D: "deleted", R: "renamed" };

export async function changedOf(top: string, base: string, now: string, env: Env): Promise<Changed[]> {
  if (base === now) return [];
  const parts = (await runGit(top, ["diff-tree", "-r", "-M", "-z", "--raw", "--numstat", base, now], env)).split("\0");
  const files: Changed[] = [];
  let at = 0;
  // 먼저 파일마다 ":<모드> <모드> <해시> <해시> <상태>"와 이름이, 그다음 같은 순서로 줄 수가 온다.
  while (parts[at]?.startsWith(":")) {
    const [status, key] = [parts[at]!.split(" ")[4]![0]!, parts[at]!.slice(1)];
    const from = status === "R" ? parts[++at] : undefined;
    files.push({ path: parts[at + 1]!, ...(from ? { from } : {}), how: HOW[status] ?? "changed", added: 0, removed: 0, binary: false, key });
    at += 2;
  }
  for (const file of files) {
    const [added, removed] = parts[at]!.split("\t") as [string, string];
    Object.assign(file, added === "-" ? { binary: true } : { added: Number(added), removed: Number(removed) });
    at += file.from ? 3 : 1;
  }
  return files;
}

/** 한 파일의 전과 후. 바뀌지 않은 줄도 모두 담는다. */
const patchOf = (top: string, base: string, now: string, file: Changed, env: Env) => runGit(top, [
  "--literal-pathspecs", "diff-tree", "-r", "-M", "-p", "-U1000000", "--no-color", "--no-ext-diff", "--no-textconv", base, now, "--", ...(file.from ? [file.from] : []), file.path,
], env);

/** 이보다 많이 바뀐 파일과, 앞의 파일들까지 합쳐 이보다 많아진 뒤의 파일은 사용자가 펼칠 때 읽는다. */
const MANY = 2000;
const TOTAL = 20_000;

/** 한 태스크가 고친 파일들. */
export interface Share { id: string; title: string; added: number; removed: number }
/** 어느 태스크가 고쳤는지 모르는 파일은 이 이름으로 모은다. */
const UNKNOWN = "";

/** 앱에 보이는 것. 코드는 파일마다 따로 보낸다(Sheet). 그래서 한 파일이 바뀌면 그 파일만 다시 읽는다. */
export interface Changes {
  added: number; removed: number;
  /** 골라 볼 태스크. 나눌 것이 없으면 비어 있다. */
  tasks: Share[];
  /** 결과 탭을 열면 먼저 보일 파일. 없으면 코드다 (results.ts). */
  first?: string;
  /** kind: 무엇으로 보일까. step: 다른 결과를 만드는 데 쓴 중간 자료다. by: 고친 태스크들. 폴더끼리 모은 순서. 여러 저장소가 바뀌었으면 path, from, dir이 저장소의 이름으로 시작해 서로 겹치지 않는다. at: 절대 경로. large: 펼칠 때 읽는다. */
  files: Shown[];
}
export type Shown = Changed & { at: string; name: string; dir: string; kind: Kind; step?: true; by: string[]; large?: true };
export type Sheet = Omit<Diff, "cut"> & { path: string; key: string; note?: string };

/** 보이는 파일 하나를 읽을 자리: 저장소의 맨 위 폴더와 그 전후 트리, 그 저장소에서의 경로. own: Git 저장소가 아닌 폴더다. */
export interface Source { top: string; base: string; now: string; file: Changed; env: Env; own: boolean }
export interface Compared {
  changes: Changes;
  /** 화면의 path마다 */
  sources: Map<string, Source>;
}

/** 바뀐 것이 없거나 남겨 둔 트리가 모두 치워졌으면 null. */
export async function changesOf(id: string, base: Trees, now: Trees, given: Env): Promise<Compared | null> {
  const repos = new Map<string, Source[]>();
  await Promise.all(Object.keys(base).filter((folder) => now[folder]).map(async (folder) => {
    const { env, own } = readerOf(id, folder, given);
    try {
      // 한 저장소의 폴더를 여럿 맡겼어도 트리는 저장소 전체의 것이라 한 번만 센다.
      const top = await topOf(folder, env);
      const files = await changedOf(top, base[folder]!, now[folder]!, env);
      if (files.length) repos.set(top, files.map((file) => ({ top, base: base[folder]!, now: now[folder]!, file, env, own })));
    } catch {
      // 이 저장소만 뺀다.
    }
  }));
  if (!repos.size) return null;
  const tops = [...repos.keys()];
  const labels = projectLabels(tops);
  const sources = new Map<string, Source>();
  // 저장소가 아닌 폴더 안에 저장소도 맡겼으면 한 파일이 두 번 나온다.
  const seen = new Set<string>();
  const files = tops.flatMap((top, i) => repos.get(top)!.flatMap((source): Shown[] => {
    const at = join(top, source.file.path);
    if (seen.size === seen.add(at).size) return [];
    const named = (path: string) => (tops.length > 1 ? `${labels[i]}/${path}` : path);
    const path = named(source.file.path);
    sources.set(path, source);
    return [{ ...source.file, path, at, ...(source.file.from ? { from: named(source.file.from) } : {}), name: basename(path), dir: path.includes("/") ? dirname(path) : "", kind: kindOf(path, source.own), by: [] }];
  })).sort((a, b) => order(a.dir, b.dir) || order(a.name, b.name));
  const sum = (key: "added" | "removed") => files.reduce((all, f) => all + f[key], 0);
  let read = 0;
  return {
    sources,
    changes: {
      added: sum("added"), removed: sum("removed"), tasks: [],
      files: files.map((f) => {
        const lines = f.added + f.removed;
        const large = lines > MANY || (read += lines) > TOTAL;
        return { ...f, ...(large ? { large } : {}) };
      }),
    },
  };
}

/** 파일마다 고친 태스크를 적고, 코드는 태스크마다 모은다. wrote: 태스크마다 고친 파일의 절대 경로. 한 파일을 여러 태스크가 고쳤으면 모두에 들어간다. */
export function byTask(changes: Changes, wrote: ReadonlyMap<string, ReadonlySet<string>>, titleOf: (id: string) => string): Changes {
  const files = changes.files.map((file) => {
    const by = [...wrote].filter(([, paths]) => paths.has(file.at)).map(([id]) => id);
    return { ...file, by: by.length ? by : [UNKNOWN] };
  });
  const tasks = [...wrote.keys(), UNKNOWN].flatMap((id): Share[] => {
    const its = files.filter((file) => file.kind === "code" && file.by.includes(id));
    const sum = (key: "added" | "removed") => its.reduce((all, file) => all + file[key], 0);
    return its.length ? [{ id, title: id === UNKNOWN ? say("No task recorded") : titleOf(id), added: sum("added"), removed: sum("removed") }] : [];
  });
  return { ...changes, files, tasks: tasks.length > 1 ? tasks : [] };
}

const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 한 파일의 전과 후. path는 화면의 것이다. 그 사이 트리가 치워졌으면 읽지 못했다고 적는다. */
export async function sheetOf(path: string, { top, base, now, file, env }: Source): Promise<Sheet> {
  const as = { path, key: file.key };
  try {
    const { cut, ...diff } = diffOf(file.binary ? "" : await patchOf(top, base, now, file, env), file.path);
    return { ...as, ...diff, note: noteOf(file, diff.parts.length > 0, cut) };
  } catch {
    return { ...as, old: [], now: [], parts: [], note: say("This file could not be read.") };
  }
}

function noteOf(file: Changed, text: boolean, cut: boolean): string | undefined {
  if (file.binary) return say("This is not a text file, so its changes cannot be shown.");
  if (cut) return say("This file is very long. Only the beginning is shown.");
  if (text) return undefined;
  return file.how === "renamed" ? say("Renamed. The text is the same.") : file.how === "changed" ? say("Only the file's permissions changed.") : say("The file is empty.");
}

/** 결과의 한 곳에 단 말. 코드면 그 줄(old면 바뀌기 전의 줄), 표면 그 칸, 글이면 고른 글이다. */
export interface Remark {
  path: string;
  old: boolean;
  line: number | null;
  cell: string | null;
  quote: string;
  text: string;
}

/** 단 말을 리드에게 할 말 뒤에 붙인다. 자리는 그 사이 바뀔 수 있어 거기 적힌 글도 적는다. */
export function saidOf(text: string, notes: readonly Remark[]): string {
  const said = notes.map(({ path, old, line, cell, quote, text }) =>
    `${path}${line === null ? "" : `:${line}`}${cell === null ? "" : ` (${cell})`}${old ? ` ${say("(before the change)")}` : ""}${quote ? `\n> ${quote.slice(0, line === null ? 1000 : 200).replaceAll("\n", "\n> ")}` : ""}\n\n${text}`);
  return [text, ...said].filter(Boolean).join("\n\n");
}
