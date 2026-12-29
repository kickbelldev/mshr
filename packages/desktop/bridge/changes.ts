/**
 * 맡긴 일이 바꾼 코드. 맡길 때의 파일 내용을 Git 트리로 남겨 두고, 지금 내용이나 일이 끝났을 때의 내용과 견준다.
 * 그래서 커밋하지 않은 수정이 있던 폴더에서도 맡긴 뒤에 바뀐 것만 나오고, 도중에 커밋해도 달라지지 않는다.
 * 사용자의 인덱스, HEAD, 브랜치는 건드리지 않는다.
 *
 * 에이전트들이 한 폴더에서 함께 일하므로 어느 작업이 바꿨는지는 알 수 없다. 그동안 사용자가 직접 고친 것도 들어간다.
 */
import { execFile, type ExecFileOptions } from "node:child_process";
import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { projectLabels } from "../../ui/app/format.js";
import { diffOf, type Diff } from "./diff.js";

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

/** Git에 넣지 않은 파일 가운데 이보다 큰 것은 견주지 않는다: 데이터나 빌드 결과를 맡길 때마다 저장소에 복사하지 않게. */
const LARGE = 4 << 20;

type Env = NodeJS.ProcessEnv;
function git(cwd: string, args: string[], env: Env, input?: string): Promise<string> {
  const options: ExecFileOptions = { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 64 << 20, timeout: 20_000 };
  return new Promise((done, fail) => {
    const child = execFile("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.safecrlf=false", ...args], options, (error, out) => (error ? fail(error) : done(String(out))));
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}
const listed = (text: string) => text.split("\0").filter(Boolean);
/** mshr이 쓰는 폴더의 밖인가. */
const outside = (path: string) => !path.split("/").includes(".mshr");

/** 저장소의 맨 위 폴더. 하위 폴더에서 맡겨도 에이전트는 그 밖의 파일까지 고칠 수 있다. */
export const topOf = async (cwd: string, env: Env) => (await git(cwd, ["rev-parse", "--show-toplevel"], env)).replace(/\n$/, "");

/** 작업 폴더의 지금 내용을 담은 트리. .gitignore에 적힌 것과 .mshr은 뺀다. Git 저장소가 아니거나 읽지 못하면 undefined. */
export async function treeOf(cwd: string, env: Env): Promise<string | undefined> {
  let dir: string | undefined;
  try {
    const top = await topOf(cwd, env);
    dir = await mkdtemp(join(tmpdir(), "mshr-index-"));
    const index = { ...env, GIT_INDEX_FILE: join(dir, "index") };
    // 사용자의 인덱스를 베끼면 바뀌지 않은 파일을 다시 읽지 않는다. 아직 아무것도 넣지 않은 저장소에는 없다.
    await copyFile(resolve(top, (await git(top, ["rev-parse", "--git-path", "index"], env)).trim()), index.GIT_INDEX_FILE).catch(() => {});
    const fresh = listed(await git(top, ["diff-files", "--name-only", "-z"], index)).filter(outside);
    // 폴더(/로 끝난다)는 안에 있는 다른 저장소다.
    for (const path of listed(await git(top, ["ls-files", "-o", "--exclude-standard", "-z"], index))) {
      if (path.endsWith("/") || !outside(path)) continue;
      const stat = await lstat(join(top, path)).catch(() => undefined);
      if (stat && stat.size <= LARGE) fresh.push(path);
    }
    if (fresh.length) await git(top, ["update-index", "--add", "--remove", "-z", "--stdin"], index, fresh.join("\0") + "\0");
    return (await git(top, ["write-tree"], index)).trim();
  } catch {
    return undefined;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

/** 폴더마다의 내용. 일이 여러 저장소에 걸칠 수 있다. Git 저장소가 아닌 폴더는 빠진다. */
export type Trees = Record<string, string>;
export async function treesOf(folders: string[], env: Env): Promise<Trees | undefined> {
  const trees = await Promise.all(folders.map(async (folder) => [folder, await treeOf(folder, env)] as const));
  const read = trees.filter((one): one is [string, string] => one[1] !== undefined);
  return read.length ? Object.fromEntries(read) : undefined;
}

const HOW: Record<string, Changed["how"]> = { A: "added", D: "deleted", R: "renamed" };

export async function changedOf(top: string, base: string, now: string, env: Env): Promise<Changed[]> {
  if (base === now) return [];
  const parts = (await git(top, ["diff-tree", "-r", "-M", "-z", "--raw", "--numstat", base, now], env)).split("\0");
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
const patchOf = (top: string, base: string, now: string, file: Changed, env: Env) => git(top, [
  "--literal-pathspecs", "diff-tree", "-r", "-M", "-p", "-U1000000", "--no-color", "--no-ext-diff", "--no-textconv", base, now, "--", ...(file.from ? [file.from] : []), file.path,
], env);

/** 이보다 많이 바뀐 파일과, 앞의 파일들까지 합쳐 이보다 많아진 뒤의 파일은 사용자가 펼칠 때 읽는다. */
const MANY = 2000;
const TOTAL = 20_000;

/** 앱에 보이는 것. 코드는 파일마다 따로 보낸다(Sheet). 그래서 한 파일이 바뀌면 그 파일만 다시 읽는다. */
export interface Changes {
  added: number; removed: number;
  /** 폴더끼리 모은 순서. 여러 저장소가 바뀌었으면 path, from, dir이 저장소의 이름으로 시작해 서로 겹치지 않는다. at: 절대 경로. large: 펼칠 때 읽는다. */
  files: (Changed & { at: string; name: string; dir: string; large?: true })[];
}
export type Sheet = Omit<Diff, "cut"> & { path: string; key: string; note?: string };

/** 보이는 파일 하나를 읽을 자리: 저장소의 맨 위 폴더와 그 전후 트리, 그 저장소에서의 경로. */
export interface Source { top: string; base: string; now: string; file: Changed }
export interface Compared {
  changes: Changes;
  /** 화면의 path마다 */
  sources: Map<string, Source>;
}

/** 바뀐 것이 없거나 남겨 둔 트리가 모두 치워졌으면 null. */
export async function changesOf(base: Trees, now: Trees, env: Env): Promise<Compared | null> {
  const repos = new Map<string, Source[]>();
  await Promise.all(Object.keys(base).filter((folder) => now[folder]).map(async (folder) => {
    try {
      // 한 저장소의 폴더를 여럿 맡겼어도 트리는 저장소 전체의 것이라 한 번만 센다.
      const top = await topOf(folder, env);
      const files = await changedOf(top, base[folder]!, now[folder]!, env);
      if (files.length) repos.set(top, files.map((file) => ({ top, base: base[folder]!, now: now[folder]!, file })));
    } catch {
      // 이 저장소만 뺀다.
    }
  }));
  if (!repos.size) return null;
  const tops = [...repos.keys()];
  const labels = projectLabels(tops);
  const sources = new Map<string, Source>();
  const files = tops.flatMap((top, i) => repos.get(top)!.map((source) => {
    const named = (path: string) => (tops.length > 1 ? `${labels[i]}/${path}` : path);
    const path = named(source.file.path);
    sources.set(path, source);
    return { ...source.file, path, at: join(top, source.file.path), ...(source.file.from ? { from: named(source.file.from) } : {}), name: basename(path), dir: path.includes("/") ? dirname(path) : "" };
  })).sort((a, b) => order(a.dir, b.dir) || order(a.name, b.name));
  const sum = (key: "added" | "removed") => files.reduce((all, f) => all + f[key], 0);
  let read = 0;
  return {
    sources,
    changes: {
      added: sum("added"), removed: sum("removed"),
      files: files.map((f) => {
        const lines = f.added + f.removed;
        const large = lines > MANY || (read += lines) > TOTAL;
        return { ...f, ...(large ? { large } : {}) };
      }),
    },
  };
}
const order = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 한 파일의 전과 후. path는 화면의 것이다. 그 사이 트리가 치워졌으면 읽지 못했다고 적는다. */
export async function sheetOf(path: string, { top, base, now, file }: Source, env: Env): Promise<Sheet> {
  const as = { path, key: file.key };
  try {
    const { cut, ...diff } = diffOf(file.binary ? "" : await patchOf(top, base, now, file, env), file.path);
    return { ...as, ...diff, note: noteOf(file, diff.parts.length > 0, cut) };
  } catch {
    return { ...as, old: [], now: [], parts: [], note: "This file could not be read." };
  }
}

function noteOf(file: Changed, text: boolean, cut: boolean): string | undefined {
  if (file.binary) return "This is not a text file, so its changes cannot be shown.";
  if (cut) return "This file is very long. Only the beginning is shown.";
  if (text) return undefined;
  return file.how === "renamed" ? "Renamed. The text is the same." : file.how === "changed" ? "Only the file's permissions changed." : "The file is empty.";
}

/** 코드의 한 줄에 단 말. old면 바뀌기 전의 줄이다. */
export interface Remark {
  path: string;
  old: boolean;
  line: number;
  quote: string;
  text: string;
}

/** 줄에 단 말을 리드에게 할 말 뒤에 붙인다. 줄 번호는 그 사이 바뀔 수 있어 그 줄의 글도 적는다. */
export function saidOf(text: string, notes: readonly Remark[]): string {
  const said = notes.map(({ path, old, line, quote, text }) =>
    `${path}:${line}${old ? " (before the change)" : ""}${quote ? `\n> ${quote.slice(0, 200)}` : ""}\n\n${text}`);
  return [text, ...said].filter(Boolean).join("\n\n");
}
