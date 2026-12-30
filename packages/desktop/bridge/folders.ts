/**
 * 맡긴 폴더의 내용을 어디에 담는가. Git 저장소면 그 저장소에 트리로 담는다.
 * 아니면 작업의 폴더에 그 폴더만 보는 저장소(kept/<이름>.git)를 하나 두고 거기에 담아, 바뀐 것을 견주는 나머지는 똑같이 한다.
 * 사용자의 폴더에는 아무것도 만들지 않고, 작업을 지우면 함께 사라진다.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { listed, outside, physical, runGit, topOf, treeOf } from "@mshr/core";
import { isInside, workDir } from "@mshr/project";

type Env = NodeJS.ProcessEnv;
/** 폴더마다의 내용(Git 트리). 일이 여러 폴더에 걸칠 수 있다. 읽지 못한 폴더는 빠진다. */
export type Trees = Record<string, string>;

/** 맡길 때 있던 파일은 최근에 고친 것부터 이만큼만 담는다. 나머지는 바뀌어도 모르지만, 새로 만든 파일은 모두 보인다. */
const FILES = 5000;
const BYTES = 200 << 20;
/** 이보다 큰 파일은 담지 않는다. */
const LARGE = 50 << 20;
/** 결과로 볼 일이 없는 것. */
const NEVER = [".DS_Store", "Thumbs.db", "~$*", ".~lock.*", "node_modules/", ".venv/", "venv/", "__pycache__/"];

const keptAt = (id: string, folder: string) => join(workDir(id), "kept", `${createHash("sha256").update(folder).digest("hex").slice(0, 16)}.git`);
/** dir: 그 폴더의 내용을 담는 저장소. */
export const at = (dir: string, folder: string, env: Env): Env => ({ ...env, GIT_DIR: dir, GIT_WORK_TREE: folder });
const isMade = (dir: string) => existsSync(join(dir, "HEAD"));

/** 그 폴더의 트리를 읽을 환경. own: Git 저장소가 아니어서 따로 담아 둔 폴더다. */
export function readerOf(id: string, folder: string, env: Env): { env: Env; own: boolean } {
  const dir = keptAt(id, folder);
  return isMade(dir) ? { env: at(dir, folder, env), own: true } : { env, own: false };
}

/** 저장소가 있지만 읽지 못하는 것(권한, 망가진 저장소)과 저장소가 아닌 것을 가린다. */
async function isPlain(folder: string, env: Env): Promise<boolean> {
  try {
    await topOf(folder, { ...env, LC_ALL: "C" });
    return false;
  } catch (error) {
    return /not a git repository/i.test((error as Error).message);
  }
}

async function make(dir: string, folder: string, env: Env): Promise<void> {
  await mkdir(join(dir, ".."), { recursive: true, mode: 0o700 });
  // 만들다 만 것을 다 만든 것으로 보지 않게, 다른 이름으로 만들어 옮긴다.
  const half = await mkdtemp(`${dir}-`);
  try {
    const own = at(half, folder, env);
    await runGit(folder, ["init", "-q", "--template="], own);
    for (const [name, value] of [["core.autocrlf", "false"], ["core.looseCompression", "1"]]) await runGit(folder, ["config", name!, value!], own);
    await mkdir(join(half, "info"), { recursive: true });
    await writeFile(join(half, "info", "exclude"), NEVER.join("\n") + "\n");
    await writeFile(join(half, "skipped.json"), JSON.stringify(await tooMuch(folder, own)));
    await rename(half, dir);
  } finally {
    await rm(half, { recursive: true, force: true });
  }
}

/** 담지 않을 파일들. */
async function tooMuch(folder: string, env: Env): Promise<string[]> {
  const paths = listed(await runGit(folder, ["ls-files", "-o", "--exclude-standard", "-z"], env)).filter((path) => !path.endsWith("/") && outside(path));
  const files = await Promise.all(paths.map(async (path) => ({ path, stat: await lstat(join(folder, path)).catch(() => undefined) })));
  let bytes = 0;
  return files.sort((a, b) => (b.stat?.mtimeMs ?? 0) - (a.stat?.mtimeMs ?? 0)).filter(({ stat }, i) => {
    const size = stat && stat.size <= LARGE ? stat.size : 0;
    return i >= FILES || !stat || stat.size > LARGE || (bytes += size) > BYTES;
  }).map(({ path }) => path);
}

/** 따로 담아 두는 폴더의 지금 내용. first면 담을 곳(dir)부터 만든다. 담아 둔 적이 없으면 undefined. */
export async function keptTree(dir: string, folder: string, env: Env, first = false): Promise<string | undefined> {
  if (first && !isMade(dir)) await make(dir, folder, env).catch(() => {});
  if (!isMade(dir)) return undefined;
  const skip = new Set(JSON.parse(readFileSync(join(dir, "skipped.json"), "utf8")) as string[]);
  return treeOf(folder, at(dir, folder, env), { large: LARGE, skip, own: true });
}

/** first: 일을 맡기는 때다. 이때만 담을 곳을 새로 만든다: 나중에 만들면 무엇이 바뀌었는지 견줄 것이 없다. */
export async function treesOf(id: string, folders: string[], env: Env, first = false): Promise<Trees | undefined> {
  const home = first ? physical(workDir(id)) : "";
  const trees = await Promise.all(folders.map(async (folder) => {
    const dir = keptAt(id, folder);
    // 앱이 만든 폴더를 감싸는 저장소가 있어도(홈을 통째로 Git에 넣은 사용자) 거기에 담지 않는다.
    const own = isMade(dir) || (first && ((isInside(folder, home) && !isInside(folder, join(home, "trees"))) || await isPlain(folder, env)));
    // 담을 곳을 만들지 못했으면 읽지 못한 폴더다.
    return [folder, own ? await keptTree(dir, folder, env, first) : await treeOf(folder, env)] as const;
  }));
  const read = trees.filter((one): one is [string, string] => one[1] !== undefined);
  return read.length ? Object.fromEntries(read) : undefined;
}
