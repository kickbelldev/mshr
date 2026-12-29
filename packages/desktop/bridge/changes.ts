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

export interface Changed {
  path: string;
  /** 이름이 바뀌었으면 옛 이름 */
  from?: string;
  how: "added" | "deleted" | "changed" | "renamed";
  added: number; removed: number;
  /** 글이 아니라 줄로 보일 수 없다. */
  binary: boolean;
}
/** 바뀐 코드의 한 줄. gap: 사이에 바뀌지 않아 건너뛴 줄이 있다. */
export interface Line { kind: "same" | "added" | "removed" | "gap"; old?: number; now?: number; text: string }

/** Git에 넣지 않은 파일 가운데 이보다 큰 것은 견주지 않는다: 데이터나 빌드 결과를 맡길 때마다 저장소에 복사하지 않게. */
const LARGE = 4 << 20;
const LINES = 4000;
const WIDTH = 1000;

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

const HOW: Record<string, Changed["how"]> = { A: "added", D: "deleted", R: "renamed" };

export async function changedOf(top: string, base: string, now: string, env: Env): Promise<Changed[]> {
  if (base === now) return [];
  const parts = (await git(top, ["diff-tree", "-r", "-M", "-z", "--raw", "--numstat", base, now], env)).split("\0");
  const files: Changed[] = [];
  let at = 0;
  // 먼저 파일마다 ":<모드> <모드> <해시> <해시> <상태>"와 이름이, 그다음 같은 순서로 줄 수가 온다.
  while (parts[at]?.startsWith(":")) {
    const status = parts[at]!.split(" ")[4]![0]!;
    const from = status === "R" ? parts[++at] : undefined;
    files.push({ path: parts[at + 1]!, ...(from ? { from } : {}), how: HOW[status] ?? "changed", added: 0, removed: 0, binary: false });
    at += 2;
  }
  for (const file of files) {
    const [added, removed] = parts[at]!.split("\t") as [string, string];
    Object.assign(file, added === "-" ? { binary: true } : { added: Number(added), removed: Number(removed) });
    at += file.from ? 3 : 1;
  }
  return files;
}

/** 한 파일의 바뀐 줄과 그 둘레. cut: 너무 길어 뒤를 잘랐다. */
export async function linesOf(top: string, base: string, now: string, file: Changed, env: Env): Promise<{ lines: Line[]; cut: boolean }> {
  const patch = await git(top, [
    "--literal-pathspecs", "diff-tree", "-r", "-M", "-p", "--no-color", "--no-ext-diff", "--no-textconv", base, now, "--", ...(file.from ? [file.from] : []), file.path,
  ], env);
  const lines: Line[] = [];
  let [old, next] = [0, 0];
  for (const raw of patch.slice(Math.max(0, patch.search(/^@@ /m))).split("\n").slice(0, -1)) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(raw);
    if (hunk) {
      [old, next] = [Number(hunk[1]), Number(hunk[2])];
      // 파일의 첫 줄부터면 건너뛴 것이 없다.
      if (lines.length || Math.max(old, next) > 1) lines.push({ kind: "gap", text: shown(hunk[3]!) });
      continue;
    }
    if (lines.length >= LINES) return { lines, cut: true };
    const text = shown(raw.slice(1));
    if (raw[0] === "+") lines.push({ kind: "added", now: next++, text });
    else if (raw[0] === "-") lines.push({ kind: "removed", old: old++, text });
    else if (raw[0] === " ") lines.push({ kind: "same", old: old++, now: next++, text });
  }
  return { lines, cut: false };
}

/** 앱에 보이는 것. 파일을 고르지 않았으면 읽을 줄이 있는 첫 파일을 보인다. */
export interface Changes {
  root: string; added: number; removed: number;
  files: (Changed & { name: string; dir: string })[];
  shown: { path: string; lines: Line[]; note?: string };
}

/** now가 없으면 폴더의 지금 내용과 견준다. 바뀐 것이 없거나 남겨 둔 트리가 이미 치워졌으면 null. */
export async function changesOf(cwd: string, base: string, now: string | undefined, path: string | undefined, env: Env): Promise<Changes | null> {
  try {
    const top = await topOf(cwd, env);
    now ??= await treeOf(cwd, env);
    const files = now ? await changedOf(top, base, now, env) : [];
    const file = files.find((f) => f.path === path) ?? files.find((f) => f.how !== "deleted" && f.added + f.removed > 0) ?? files[0];
    if (!file) return null;
    const { lines, cut } = file.binary ? { lines: [], cut: false } : await linesOf(top, base, now!, file, env);
    const sum = (key: "added" | "removed") => files.reduce((all, f) => all + f[key], 0);
    return {
      root: top, added: sum("added"), removed: sum("removed"),
      files: files.map((f) => ({ ...f, name: basename(f.path), dir: f.path.includes("/") ? dirname(f.path) : "" })),
      shown: { path: file.path, lines, note: noteOf(file, lines, cut) },
    };
  } catch {
    return null;
  }
}

function noteOf(file: Changed, lines: Line[], cut: boolean): string | undefined {
  if (file.binary) return "This is not a text file, so its changes cannot be shown.";
  if (cut) return `Only the first ${LINES.toLocaleString("en")} lines are shown.`;
  if (lines.length) return undefined;
  return file.how === "renamed" ? "Renamed. The text is the same." : file.how === "changed" ? "Only the file's permissions changed." : "The file is empty.";
}

/** 화면에 그대로 찍을 글: 탭은 네 칸 자리에 맞춘 빈칸으로, 한 줄로 뭉친 파일은 앞부분만. */
function shown(text: string): string {
  let out = "";
  for (const part of text.replace(/\r$/, "").slice(0, WIDTH).split(/(\t)/)) out += part === "\t" ? " ".repeat(4 - (out.length % 4)) : part;
  return text.length > WIDTH ? `${out}…` : out;
}
