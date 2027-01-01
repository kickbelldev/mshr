/**
 * 앱에서 맡긴 작업이 원래 폴더 대신 고치는 worktree. 작업마다 저장소에 하나씩 <작업의 폴더>/trees/<저장소 이름>/에 두고,
 * 다 고친 것은 사용자가 원래 폴더나 새 브랜치에 넣는다.
 *
 * 원래 폴더의 지금 내용(커밋하지 않은 수정까지)에서 시작하고, HEAD는 사용자의 것과 같다. 사용자의 인덱스와 HEAD는 건드리지 않는다.
 * 넣을 때는 세 내용을 합친다: 마지막으로 맞춘 내용(WorkTree.synced), 원래 폴더의 지금 내용, worktree의 지금 내용.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { IDENT, listed, outside, replaceTrees, runGit, Store, topOf, treeOf } from "@mshr/core";
import { dropWorkTools } from "./tool-use.js";
import { workDir, workGraph, type Work, type WorkTree } from "./works.js";

type Env = NodeJS.ProcessEnv;

/** 아직 넣지 않은 내용을 git gc가 치우지 않게 붙잡아 둔다. */
const refOf = (id: string, which: "base" | "synced") => `refs/mshr/works/${id}/${which}`;
async function hold(repo: string, id: string, which: "base" | "synced", tree: string, env: Env): Promise<void> {
  await runGit(repo, ["update-ref", refOf(id, which), await commitOf(repo, tree, env)], env);
}
const commitOf = async (repo: string, tree: string, env: Env, parent?: string) =>
  (await runGit(repo, ["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "mshr"], { ...env, ...IDENT })).trim();

/** worktree의 지금 내용을 원래 폴더와 맞춘 것으로 친다. 이 뒤로 바뀐 것만 작업이 바꾼 것이다. */
async function settle(id: string, tree: WorkTree, env: Env): Promise<WorkTree> {
  const synced = await contentOf(tree.path, env);
  for (const which of ["base", "synced"] as const) await hold(tree.repo, id, which, synced, env);
  return { ...tree, synced };
}
/** 준비 명령이 바꾼 것은 작업이 바꾼 것이 아니다. 에이전트가 일하기 전에 부른다. */
export const settleTrees = ({ id, trees = [] }: Work, env: Env): Promise<WorkTree[]> => Promise.all(trees.map((tree) => (tree.gone ? tree : settle(id, tree, env))));

async function contentOf(path: string, env: Env): Promise<string> {
  const tree = await treeOf(path, env);
  if (!tree) throw new Error(`Could not read ${path} with Git.`);
  return tree;
}

/** worktree를 만들 수 있는 폴더인가: 커밋이 하나라도 있는 Git 저장소. */
export const canPart = (folder: string, env: Env): Promise<boolean> => runGit(folder, ["rev-parse", "--verify", "--quiet", "HEAD"], env).then(() => true, () => false);

/** 폴더들의 저장소마다 worktree를 만든다. 만들 수 없는 폴더(canPart)는 빠지고, 거기서는 바로 고친다. */
export async function makeTrees(id: string, folders: string[], env: Env): Promise<WorkTree[]> {
  const repos = new Set<string>();
  for (const folder of folders) if (await canPart(folder, env)) repos.add(await topOf(folder, env));
  const trees: WorkTree[] = [];
  try {
    for (const repo of repos) {
      // 저장소들이 나란히 있어 ../web 같은 경로가 원래 폴더에서와 같다.
      const taken = trees.filter((tree) => basename(tree.repo) === basename(repo)).length;
      const path = join(workDir(id), "trees", basename(repo) + (taken ? `-${taken + 1}` : ""));
      const content = await contentOf(repo, env);
      const tree: WorkTree = { repo, path, synced: content };
      trees.push(tree);
      await clear(tree, env);
      await mkdir(dirname(path), { recursive: true });
      await runGit(repo, ["worktree", "add", "--detach", "--no-checkout", path, "HEAD"], env, { slow: true });
      await runGit(path, ["read-tree", "--reset", "-u", content], env, { slow: true });
      // 사용자가 커밋하지 않은 것은 여기서도 커밋하지 않은 수정으로 보인다.
      await runGit(path, ["reset", "--quiet"], env, { slow: true });
      // 서브모듈처럼 worktree에 옮기지 못한 것은 이 작업이 바꾼 것이 아니다.
      Object.assign(tree, await settle(id, tree, env));
      await bringAlong(repo, path, env);
    }
  } catch (error) {
    for (const tree of trees) await dropTree(id, tree, env);
    throw error;
  }
  return trees;
}

/** Git이 무시하지만 일하는 데 필요한 것: 의존성, 환경 변수, 이 컴퓨터에서만 쓰는 에이전트 설정. */
const NEEDED = /(^|\/)(node_modules|\.env(\.[^/]*)?|CLAUDE\.local\.md|\.claude\/settings\.local\.json)\/?$/;
/** 여기에 적은 것도 가져온다. Claude Code와 Codex의 worktree가 읽는 파일과 같다. */
const INCLUDE = ".worktreeinclude";
async function bringAlong(repo: string, path: string, env: Env): Promise<void> {
  const others = async (...which: string[]) => listed(await runGit(repo, ["ls-files", "-o", "-z", ...which], env));
  const ignored = (await others("-i", "--exclude-standard", "--directory")).filter((one) => NEEDED.test(one));
  const asked = existsSync(join(repo, INCLUDE)) ? await others("-i", "-X", INCLUDE, "--directory") : [];
  // 너무 커서 트리에 담지 않은 파일(git-tree.ts). /로 끝나면 안에 있는 다른 저장소다.
  const large = (await others("--exclude-standard")).filter((one) => !one.endsWith("/") && !existsSync(join(path, one)));
  const needed = new Set([...ignored, ...asked, ...large].filter(outside).map((one) => one.replace(/\/$/, "")));
  // 가져오지 못해도 에이전트가 설치할 수 있으므로 일은 시작한다.
  await Promise.allSettled([...needed].map(async (one) => {
    await mkdir(dirname(join(path, one)), { recursive: true });
    await copy(join(repo, one), dirname(join(path, one)));
  }));
}

/** 파일 시스템이 되면 내용을 함께 쓰는 사본이라 자리도 시간도 거의 들지 않는다. 링크는 안쪽을 가리키는 그대로 옮겨져, 저장소 안의 패키지는 worktree의 것을 가리킨다. */
const copy = (from: string, into: string) => new Promise<void>((done, fail) => {
  const [command, how] = process.platform === "darwin" ? ["/bin/cp", ["-c", "-R"]] : ["cp", ["-a", "--reflink=auto"]];
  execFile(command as string, [...how as string[], from, into], (error) => (error ? fail(error) : done()));
});

/** 세 내용을 합친다. clashes: 같은 곳을 서로 다르게 고친 파일. 그 파일에는 두 쪽이 충돌 표시와 함께 들어 있다. */
async function merge(repo: string, from: string, ours: string, theirs: string, env: Env): Promise<{ tree: string; clashes: string[] }> {
  if (ours === from || ours === theirs) return { tree: theirs, clashes: [] };
  const base = await commitOf(repo, from, env);
  const [a, b] = [await commitOf(repo, ours, env, base), await commitOf(repo, theirs, env, base)];
  const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b];
  // 겹친 곳이 있으면 1로 끝나고, 쓴 트리와 파일 이름은 그대로 찍는다.
  const out = await runGit(repo, args, env, { slow: true }).catch((error: { code?: number; stdout?: string }) => {
    if (error.code === 1 && error.stdout) return error.stdout;
    throw error;
  });
  const [tree, ...clashes] = listed(out);
  return { tree: tree!, clashes: [...new Set(clashes)] };
}

const storeOf = (work: Work, root: string) => new Store(root, workGraph(work.id));
/** 저장소가 여럿이면 이름을 앞에 붙인다. 바뀐 코드의 목록(앱의 changes.ts)과 같다. */
const named = (trees: WorkTree[], tree: WorkTree, files: string[]) => (trees.length > 1 ? files.map((file) => `${basename(tree.path)}/${file}`) : files);

/** clashes: 넣지 못한 까닭이 된 파일. 있으면 아무것도 쓰지 않았다. */
export interface Taken { trees: WorkTree[]; files: string[]; clashes: string[] }

/** 아직 넣지 않은 것을 원래 폴더에 커밋하지 않은 수정으로 넣는다. 어느 저장소든 겹치는 곳이 있으면 시작하지 않는다. */
export async function applyTrees(work: Work, env: Env): Promise<Taken> {
  const all = work.trees ?? [];
  const plans = await Promise.all(all.map(async (tree) => {
    const [ours, now] = [await contentOf(tree.repo, env), await contentOf(tree.path, env)];
    return { tree, ours, now, merged: now === tree.synced ? undefined : await merge(tree.repo, tree.synced, ours, now, env) };
  }));
  const clashes = plans.flatMap(({ tree, merged }) => named(all, tree, merged?.clashes ?? []));
  if (clashes.length) return { trees: all, files: [], clashes };
  const changed = plans.flatMap(({ merged, ...plan }) => (merged ? [{ ...plan, store: storeOf(work, plan.tree.repo), from: plan.ours, to: merged.tree }] : []));
  const results = replaceTrees(changed);
  const taken: Taken = { trees: [...all], files: [], clashes };
  for (const [i, { tree, now }] of changed.entries()) {
    const { ok, files } = results[i]!;
    // 견주지 않는 파일(git-tree.ts의 LARGE)이 그 자리에 있거나, 읽고 나서 쓰기 전에 사용자가 같은 곳을 또 고쳤다.
    (ok ? taken.files : taken.clashes).push(...named(all, tree, files));
    if (!ok) continue;
    await hold(tree.repo, work.id, "synced", now, env);
    taken.trees[all.indexOf(tree)] = { ...tree, synced: now, at: Date.now(), branch: undefined };
  }
  return taken;
}

/** 고친 것이 원래 폴더에 다 있는가. 앱으로 넣었든, 브랜치나 풀 리퀘스트를 거쳐 들어왔든, 넣어 보아 바뀔 것이 없으면 다 있는 것이다. */
export async function isApplied({ trees = [] }: Work, env: Env): Promise<boolean> {
  for (const { repo, path, synced, gone } of trees) {
    if (gone) continue;
    const now = await contentOf(path, env);
    if (now === synced) continue;
    const ours = await contentOf(repo, env);
    const { tree, clashes } = await merge(repo, synced, ours, now, env);
    if (clashes.length || tree !== ours) return false;
  }
  return true;
}

/** 넣지 않은 것이 없는 worktree를 원래 폴더의 지금 내용과 커밋에서 다시 시작하게 한다. 새로 맡은 일을 옛 코드 위에서 하지 않게. */
export async function freshen(work: Work, env: Env): Promise<WorkTree[]> {
  const trees: WorkTree[] = [];
  for (const tree of work.trees ?? []) {
    const [ours, now] = [await contentOf(tree.repo, env), await contentOf(tree.path, env)];
    if (now !== tree.synced || (now !== ours && !replaceTrees([{ store: storeOf(work, tree.path), from: now, to: ours }])[0]!.ok)) {
      trees.push(tree);
      continue;
    }
    // 내용이 같아도 사용자가 그새 커밋했을 수 있다.
    await runGit(tree.path, ["reset", "--quiet", (await runGit(tree.repo, ["rev-parse", "HEAD"], env)).trim()], env, { slow: true });
    const fresh = await settle(work.id, tree, env);
    // 원래 폴더에서 들어온 것은 작업이 바꾼 것이 아니므로 풀 리퀘스트에 더하지 않는다.
    trees.push(fresh.pull ? { ...fresh, pull: { ...fresh.pull, tree: fresh.synced } } : fresh);
  }
  return trees;
}

/** 원래 폴더의 새 내용을 worktree에 들인다. 겹친 곳에는 충돌 표시가 남아, 에이전트가 풀고 나면 그대로 넣을 수 있다. */
export async function catchUp(work: Work, env: Env): Promise<{ trees: WorkTree[]; clashes: string[] }> {
  const all = work.trees ?? [];
  const [trees, clashes]: [WorkTree[], string[]] = [[], []];
  for (const tree of all) {
    const [ours, now] = [await contentOf(tree.repo, env), await contentOf(tree.path, env)];
    const merged = await merge(tree.repo, tree.synced, ours, now, env);
    if (!merged.clashes.length) {
      trees.push(tree);
      continue;
    }
    const [done] = replaceTrees([{ store: storeOf(work, tree.path), from: now, to: merged.tree }]);
    if (!done!.ok) throw new Error(`Could not update ${tree.path}: ${done!.error}`);
    for (const which of ["base", "synced"] as const) await hold(tree.repo, work.id, which, ours, env);
    clashes.push(...named(all, tree, merged.clashes));
    trees.push({ ...tree, synced: ours });
  }
  return { trees, clashes };
}

/** 새 브랜치를 만들면 어디에 무엇이 들어갈지. 아무것도 쓰지 않는다. plans: 넣을 것이 있는 저장소. */
export async function toBranch(work: Work, title: string, env: Env): Promise<{ branch: string; plans: { tree: WorkTree; head: string; now: string; from: string; merged: { tree: string; clashes: string[] } }[]; clashes: string[] }> {
  const all = work.trees ?? [];
  const plans = (await Promise.all(all.filter(({ gone }) => !gone).map(async (tree) => {
    const [head, now] = [(await runGit(tree.repo, ["rev-parse", "HEAD"], env)).trim(), await contentOf(tree.path, env)];
    const base = (await runGit(tree.repo, ["rev-parse", `${refOf(work.id, "base")}^{tree}`], env)).trim();
    const from = (await runGit(tree.repo, ["rev-parse", `${head}^{tree}`], env)).trim();
    return { tree, head, now, from, merged: await merge(tree.repo, base, from, now, env) };
  }))).filter(({ from, merged }) => merged.tree !== from);
  const clashes = plans.flatMap(({ tree, merged }) => named(all, tree, merged.clashes));
  const branch = await freeBranch(plans.map(({ tree }) => tree.repo), title, env);
  return { branch, plans, clashes };
}

/** 올린 브랜치의 끝(tip) 위에, 그 뒤로(since) worktree에서 바뀐 것만 담은 커밋을 만든다. 브랜치는 옮기지 않는다. 바뀐 것이 없으면 commit이 없다. */
export async function commitOnto({ repo, path }: WorkTree, tip: string, since: string, message: string, env: Env): Promise<{ commit?: string; now: string; clashes: string[] }> {
  const now = await contentOf(path, env);
  const from = (await runGit(repo, ["rev-parse", `${tip}^{tree}`], env)).trim();
  const merged = await merge(repo, since, from, now, env);
  if (merged.clashes.length || merged.tree === from) return { now, clashes: merged.clashes };
  return { commit: (await runGit(repo, ["commit-tree", merged.tree, "-p", tip, "-m", message], env)).trim(), now, clashes: [] };
}

/** 사용자의 지금 커밋 위에, 맡긴 뒤로 바뀐 것만 담은 커밋 하나로 새 브랜치를 만든다. 체크아웃하지 않는다. */
export async function branchTrees(work: Work, title: string, env: Env): Promise<Taken & { branch: string }> {
  const all = work.trees ?? [];
  const { plans, clashes, branch } = await toBranch(work, title, env);
  if (clashes.length || !plans.length) return { trees: all, files: [], clashes, branch };
  const files: string[] = [];
  const trees = new Map(all.map((tree) => [tree, tree]));
  for (const { tree, head, now, from, merged } of plans) {
    // 사용자의 브랜치에 남는 커밋이라 사용자의 이름으로 만든다.
    const commit = (await runGit(tree.repo, ["commit-tree", merged.tree, "-p", head, "-m", title], env)).trim();
    await runGit(tree.repo, ["branch", "--no-track", branch, commit], env);
    files.push(...named(all, tree, listed(await runGit(tree.repo, ["diff-tree", "-r", "-z", "--name-only", from, merged.tree], env))));
    // 원래 폴더에는 없으므로 synced는 그대로다. 나중에 그쪽에 넣어도 모두 들어간다.
    trees.set(tree, { ...tree, at: Date.now(), branch: { name: branch, tree: now } });
  }
  return { trees: [...trees.values()], files, clashes, branch };
}

async function freeBranch(repos: string[], title: string, env: Env): Promise<string> {
  const words = title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");
  const name = `mshr/${[...words].slice(0, 40).join("").replace(/-$/, "") || "work"}`;
  const taken = (branch: string) => Promise.all(repos.map((repo) => runGit(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], env).then(() => true, () => false))).then((found) => found.some(Boolean));
  for (let n = 1; ; n++) {
    const branch = n > 1 ? `${name}-${n}` : name;
    if (!await taken(branch)) return branch;
  }
}

/** 이보다 오래 그대로인, 다 넣은 worktree는 치운다. 의존성 사본이 자리를 차지한다. */
const KEEP = 7 * 24 * 3_600_000;

/** 다 넣었거나 바뀐 것이 없고 오래된 worktree를 치운다. 넣지 않은 것이 하나라도 있으면 그대로 둔다. 치웠으면 true. */
export async function tidyTrees({ id, at: given, trees }: Work, env: Env, now = Date.now()): Promise<boolean> {
  if (!trees?.length || trees.some(({ at, gone }) => gone || now - (at ?? given) < KEEP)) return false;
  for (const { path, synced, branch } of trees) if (![synced, branch?.tree].includes(await contentOf(path, env))) return false;
  for (const tree of trees) await dropTree(id, tree, env);
  return true;
}

/** 작업을 기록, 지도, worktree까지 모두 지운다. 넣지 않은 것도 사라진다. 저장소의 .mshr/에 있는 지도는 그대로다. */
export async function removeWork({ id, trees = [] }: Work, env: Env): Promise<void> {
  for (const tree of trees) if (!tree.gone) await dropTree(id, tree, env);
  dropWorkTools(id);
  await rm(workDir(id), { recursive: true, force: true });
}

async function clear({ repo, path }: WorkTree, env: Env): Promise<void> {
  await runGit(repo, ["worktree", "remove", "--force", path], env, { slow: true }).catch(() => {});
  await rm(path, { recursive: true, force: true });
  await runGit(repo, ["worktree", "prune"], env).catch(() => {});
}

async function dropTree(id: string, tree: WorkTree, env: Env): Promise<void> {
  await clear(tree, env);
  for (const which of ["base", "synced"] as const) await runGit(tree.repo, ["update-ref", "-d", refOf(id, which)], env).catch(() => {});
}
