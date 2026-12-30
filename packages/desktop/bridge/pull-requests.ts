/**
 * 따로 고친 것을 GitHub의 풀 리퀘스트로 올린다. 사용자가 깔고 로그인해 둔 GitHub CLI(gh)를 부르므로 앱은 토큰을 갖지 않는다.
 * 브랜치를 만드는 일은 @mshr/project의 work-trees.ts가 하고, 여기서는 올리는 일만 한다. 사용자의 폴더와 체크아웃은 건드리지 않는다.
 */
import { execFile } from "node:child_process";
import { runGit, treeOf } from "@mshr/core";
import { branchTrees, commitOnto, toBranch, type Work, type WorkTree } from "@mshr/project";
import { say } from "./words.js";

type Env = NodeJS.ProcessEnv;
type Keep = (trees: WorkTree[]) => void;

/** 올리기 전에 보일 것. notes: 미리 알 것. */
export interface Proposal { about: string; title: string; body: string; notes: string[] }

/** 묻는 창을 띄울 수 없으므로, 로그인이 필요하면 기다리지 말고 실패하게 한다. 사용자의 훅(pre-push, LFS)은 돌린다. */
function run(command: string, args: string[], cwd: string, env: Env, input = ""): Promise<string> {
  const quiet = { ...env, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0", NO_COLOR: "1" };
  return new Promise((done, fail) => {
    const child = execFile(command, args, { cwd, env: quiet, timeout: 180_000, maxBuffer: 8 << 20 }, (error, out, err) => {
      if (!error) return done(out.trim());
      if (command === "gh" && error.code === "ENOENT") return fail(new Error(say("Install the GitHub CLI (gh) and run “gh auth login” to make pull requests here.")));
      fail(new Error(String(err).trim().split("\n").slice(-4).join("\n") || error.message));
    });
    child.stdin!.on("error", () => {});
    child.stdin!.end(input);
  });
}

interface Target { base: string; repo: string }
/** 풀 리퀘스트를 받을 저장소와 그 기본 브랜치. */
async function targetOf(repo: string, env: Env): Promise<Target> {
  const { nameWithOwner, defaultBranchRef } = JSON.parse(await run("gh", ["repo", "view", "--json", "nameWithOwner,defaultBranchRef"], repo, env)) as { nameWithOwner: string; defaultBranchRef: { name: string } };
  return { repo: nameWithOwner, base: defaultBranchRef.name };
}

/** 브랜치를 올릴 원격. 사용자가 정해 둔 곳, 없으면 origin이나 하나뿐인 원격. */
async function remoteOf(repo: string, env: Env): Promise<{ name: string; owner?: string }> {
  const set = (await runGit(repo, ["config", "--get", "remote.pushDefault"], env).catch(() => "")).trim();
  const all = (await runGit(repo, ["remote"], env)).trim().split("\n");
  const name = set || (all.includes("origin") ? "origin" : all[0]!);
  const url = (await runGit(repo, ["remote", "get-url", "--push", name], env)).trim();
  return { name, owner: /[:/]([^/:]+)\/[^/]+?(?:\.git)?\/?$/.exec(url)?.[1] };
}

const labelOf = (url: string) => `#${url.split("/").at(-1)}`;
export const pullsOf = (trees: WorkTree[] = []): { label: string; url: string }[] => trees.flatMap(({ pull }) => (pull ? [{ label: labelOf(pull.url), url: pull.url }] : []));

/** 브랜치는 만들었는데 아직 올리지 않았다. */
export const waits = ({ branch, pull }: WorkTree) => !!branch && branch.name !== pull?.branch;
/** 브랜치에 담지 않은 것이 없으면, 전에 만든 브랜치를 그대로 올린다. */
async function made(work: Work, env: Env): Promise<WorkTree[]> {
  const trees = (work.trees ?? []).filter(({ gone }) => !gone);
  const done = await Promise.all(trees.map(async ({ path, synced, branch }) => [branch?.tree, synced].includes(await treeOf(path, env))));
  return done.every(Boolean) ? trees.filter(waits) : [];
}

export async function propose(work: Work, title: string, body: string, env: Env): Promise<Proposal> {
  const ready = await made(work, env);
  const { branch, plans, clashes } = ready.length ? { branch: "", plans: [], clashes: [] } : await toBranch(work, title, env);
  if (clashes.length) throw new Error(say("{file} builds on changes you have not committed. Commit them first, or apply this to your folder instead.", { file: clashes[0]! }));
  const repos = [...ready.map((tree) => ({ repo: tree.repo, name: tree.branch!.name })), ...plans.map(({ tree }) => ({ repo: tree.repo, name: branch }))];
  if (!repos.length) throw new Error(say("There is nothing new to put on a branch."));
  const found = await Promise.all(repos.map(async ({ repo, name }) => {
    const [target, remote] = await Promise.all([targetOf(repo, env), remoteOf(repo, env)]);
    // 사용자의 커밋 위에 만들므로, 아직 올리지 않은 커밋이 있으면 함께 올라간다.
    const extra = Number(await runGit(repo, ["rev-list", "--count", `${remote.name}/${target.base}..HEAD`], env).catch(() => "0"));
    return { about: `${target.repo} · ${target.base} ← ${name}`, note: extra ? say("{n} of your own commits on this branch that are not on {base} yet will be included.", { n: extra, base: target.base }) : undefined };
  }));
  return { about: found.map(({ about }) => about).join("\n"), title, body, notes: found.flatMap(({ note }) => note ?? []) };
}

/** 저장소마다 하나씩 올린다. 하다가 실패해도 올린 것은 keep으로 남아, 다시 누르면 나머지만 올린다. */
export async function publish(work: Work, { title, body, draft }: { title: string; body: string; draft: boolean }, env: Env, keep: Keep): Promise<{ trees: WorkTree[]; pulls: { label: string; url: string }[] }> {
  const { trees: put, clashes } = (await made(work, env)).length ? { trees: work.trees!, clashes: [] } : await branchTrees(work, title, env);
  if (clashes.length) throw new Error(say("{file} builds on changes you have not committed. Commit them first, or apply this to your folder instead.", { file: clashes[0]! }));
  const trees = [...put];
  keep(trees);
  for (const [i, tree] of trees.entries()) {
    if (!tree.branch || !waits(tree)) continue;
    const [target, remote] = await Promise.all([targetOf(tree.repo, env), remoteOf(tree.repo, env)]);
    await run("git", ["push", remote.name, `refs/heads/${tree.branch.name}:refs/heads/${tree.branch.name}`], tree.repo, env);
    const owner = target.repo.split("/")[0]!;
    const head = remote.owner && remote.owner.toLowerCase() !== owner.toLowerCase() ? `${remote.owner}:${tree.branch.name}` : tree.branch.name;
    const out = await run("gh", ["pr", "create", "--repo", target.repo, "--base", target.base, "--head", head, "--title", title, "--body-file", "-", ...(draft ? ["--draft"] : [])], tree.repo, env, body);
    const url = out.split("\n").findLast((line) => line.startsWith("https://"));
    if (!url) throw new Error(out || say("GitHub did not say where the pull request is."));
    trees[i] = { ...tree, pull: { url, branch: tree.branch.name, tree: tree.branch.tree } };
    keep(trees);
  }
  return { trees, pulls: pullsOf(trees) };
}

/** 올린 뒤에 더 고친 것을 같은 풀 리퀘스트에 커밋으로 더한다. 닫혔으면 새로 올려야 한다. */
export async function extend(work: Work, message: string, env: Env, keep: Keep): Promise<{ trees: WorkTree[]; pulls: { label: string; url: string }[] }> {
  const trees = [...(work.trees ?? [])];
  const pushed: WorkTree[] = [];
  for (const [i, tree] of trees.entries()) {
    const { pull, repo } = tree;
    if (!pull || tree.gone) continue;
    const { state } = JSON.parse(await run("gh", ["pr", "view", pull.url, "--json", "state"], repo, env)) as { state: string };
    if (state !== "OPEN") {
      // 잊어야 새로 올릴 수 있다.
      trees[i] = { ...tree, pull: undefined };
      keep(trees);
      throw new Error(say("Pull request {pull} is no longer open. Make a new one.", { pull: labelOf(pull.url) }));
    }
    const remote = await remoteOf(repo, env);
    // 그새 GitHub에서 더해진 커밋 위에 쌓는다.
    await run("git", ["fetch", "--no-tags", remote.name, `refs/heads/${pull.branch}`], repo, env);
    const tip = (await runGit(repo, ["rev-parse", "FETCH_HEAD"], env)).trim();
    const { commit, now, clashes } = await commitOnto(tree, tip, pull.tree, message, env);
    if (clashes.length) throw new Error(say("{file} was also changed on the pull request, so nothing was added.", { file: clashes[0]! }));
    if (!commit) continue;
    await run("git", ["push", remote.name, `${commit}:refs/heads/${pull.branch}`], repo, env);
    // 이 컴퓨터의 브랜치도 맞춘다. 사용자가 꺼내 두었거나 거기에 더 커밋했으면 그대로 둔다.
    await runGit(repo, ["fetch", "--quiet", ".", `${commit}:refs/heads/${pull.branch}`], env).catch(() => {});
    trees[i] = { ...tree, at: Date.now(), branch: { name: pull.branch, tree: now }, pull: { ...pull, tree: now } };
    pushed.push(trees[i]!);
    keep(trees);
  }
  if (!pushed.length) throw new Error(say("The pull request already has all of this."));
  return { trees, pulls: pullsOf(pushed) };
}

