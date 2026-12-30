/**
 * 사용자의 저장소를 건드리지 않고 지금 내용을 읽는다. 앱은 여러 저장소를 몇 초마다 읽으므로 기다리는 동안 다른 일을 할 수 있게 비동기다.
 * 저장소에 쓰는 일은 worktree.ts와 @mshr/project의 work-trees.ts에 있다.
 */
import { execFile, type ExecFileOptions } from "node:child_process";
import { copyFile, lstat, mkdtemp, rename, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Git에 넣지 않은 파일 가운데 이보다 큰 것은 견주지 않는다: 데이터나 빌드 결과를 맡길 때마다 저장소에 복사하지 않게. */
const LARGE = 4 << 20;

type Env = NodeJS.ProcessEnv;
/** 사용자의 훅은 돌리지 않는다. slow: 파일을 많이 쓰는 일이라 오래 걸릴 수 있다. */
export function runGit(cwd: string, args: string[], env: Env, { input, slow }: { input?: string; slow?: boolean } = {}): Promise<string> {
  const options: ExecFileOptions = { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 64 << 20, timeout: slow ? 0 : 20_000 };
  return new Promise((done, fail) => {
    const child = execFile("git", ["-c", "core.hooksPath=/dev/null", "-c", "core.safecrlf=false", ...args], options, (error, out, err) => {
      if (!error) return done(String(out));
      // 명령 전체가 적힌 오류 대신 Git이 한 말만 남긴다.
      const said = String(err).trim().split("\n").slice(0, 3).join("\n");
      fail(Object.assign(new Error(said || error.message), { code: error.code, stdout: String(out) }));
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}
/** 트리에 담긴 파일 하나(<트리>:<경로>)의 내용. 저장소가 쓰는 필터(git-lfs 등)를 거쳐 작업 폴더에 있는 그대로다. */
export function readFileIn(cwd: string, spec: string, env: Env, max = 64 << 20): Promise<Buffer> {
  return new Promise((done, fail) => {
    execFile("git", ["cat-file", "--filters", spec], { cwd, env: { ...env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: max, timeout: 20_000, encoding: "buffer" }, (error, out) => (error ? fail(error) : done(out)));
  });
}
/** -z로 찍은 목록. */
export const listed = (text: string) => text.split("\0").filter(Boolean);
/** mshr이 쓰는 폴더의 밖인가. */
export const outside = (path: string) => !path.split("/").includes(".mshr");

/** 저장소의 맨 위 폴더. 하위 폴더에서 맡겨도 에이전트는 그 밖의 파일까지 고칠 수 있다. */
export const topOf = async (cwd: string, env: Env) => (await runGit(cwd, ["rev-parse", "--show-toplevel"], env)).replace(/\n$/, "");

/** 시각까지 옮긴다. Git은 인덱스와 같은 초에 바뀐 파일만 내용을 다시 읽는데, 사본의 시각이 늦으면 그런 파일을 그대로인 것으로 본다. */
async function copyIndex(from: string, to: string): Promise<void> {
  const { atime, mtime } = await stat(from);
  await copyFile(from, to);
  await utimes(to, atime, mtime);
}

export interface Reading {
  /** 새 파일 가운데 이보다 큰 것은 담지 않는다. */
  large?: number;
  /** 담지 않을 파일 (저장소의 맨 위에서 잰 경로) */
  skip?: ReadonlySet<string>;
  /** 이 저장소의 인덱스는 mshr의 것이다. 읽은 것을 적어 두어 다음에는 바뀐 파일만 읽는다. */
  own?: boolean;
}

/** 작업 폴더의 지금 내용을 담은 트리. .gitignore에 적힌 것과 .mshr은 뺀다. Git 저장소가 아니거나 읽지 못하면 undefined. */
export async function treeOf(cwd: string, env: Env, { large = LARGE, skip, own }: Reading = {}): Promise<string | undefined> {
  let dir: string | undefined;
  try {
    const top = await topOf(cwd, env);
    const kept = resolve(top, (await runGit(top, ["rev-parse", "--git-path", "index"], env)).trim());
    // 되돌려 놓을 것은 같은 디스크에 두어야 한 번에 바꿔 놓을 수 있다.
    dir = await mkdtemp(own ? join(dirname(kept), "index-") : join(tmpdir(), "mshr-index-"));
    const index = { ...env, GIT_INDEX_FILE: join(dir, "index") };
    // 사용자의 인덱스를 베끼면 바뀌지 않은 파일을 다시 읽지 않는다. 아직 아무것도 넣지 않은 저장소에는 없다.
    await copyIndex(kept, index.GIT_INDEX_FILE).catch(() => {});
    const fresh = listed(await runGit(top, ["diff-files", "--name-only", "-z"], index)).filter(outside);
    // 폴더(/로 끝난다)는 안에 있는 다른 저장소다.
    for (const path of listed(await runGit(top, ["ls-files", "-o", "--exclude-standard", "-z"], index))) {
      if (path.endsWith("/") || !outside(path) || skip?.has(path)) continue;
      const file = await lstat(join(top, path)).catch(() => undefined);
      if (file && file.size <= large) fresh.push(path);
    }
    if (fresh.length) await runGit(top, ["update-index", "--add", "--remove", "-z", "--stdin"], index, { input: fresh.join("\0") + "\0", slow: own });
    const tree = (await runGit(top, ["write-tree"], index)).trim();
    if (own && fresh.length) await rename(index.GIT_INDEX_FILE, kept);
    return tree;
  } catch {
    return undefined;
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}
