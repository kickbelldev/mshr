#!/usr/bin/env node
// 조직 신호 전 구간 시험: tmux에 각본 멤버(fake-member.mjs)를 띄우고, 리드 역할은 이 스크립트가 맡는다.
// msh wait가 신호로 깨어나는지, 리드의 대응(members up, 질문 답하기, move)으로 그래프가 끝까지 가는지 본다.
// LLM은 부르지 않는다. 필요: tmux, git, 빌드된 CLI (pnpm build).
//   node scripts/signals-e2e.mjs [--worktree] [--keep] [--dir <folder>] [--agent claude|codex|"<cmd>"]
// --agent: 각본 멤버 대신 실제 에이전트를 멤버로 띄운다. 지시문은 같은 상황이 생기도록 평범한 말로 바뀐다.
// 실제 에이전트는 각본대로 움직인다는 보장이 없어서, 그래프가 끝나는지만 검사하고 나온 신호는 보고만 한다.
// --worktree: 멤버마다 git worktree에서 일한다. 바뀐 파일을 정확히 알아서 경계 침범을 꼭 잡아야 한다.
// 같은 폴더(기본)에서는 동시에 일하던 팀의 변경을 구별할 수 없어 놓칠 수 있지만, 엉뚱한 노드를 짚으면 안 된다.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("..", import.meta.url));
const CLI = join(repo, "packages/cli/dist/index.js");
const FAKE = join(repo, "scripts/fake-member.mjs");
// --dir <path>: 매번 같은 폴더에서 돌린다. 대화형 에이전트(Codex, Claude)는 새 폴더마다 신뢰를 물어서,
// 한 번 신뢰해 둔 폴더를 다시 쓰면 사람이 매번 답하지 않아도 된다. 이 스크립트가 만든 폴더만 비우고 다시 쓴다.
const dirArg = process.argv.includes("--dir") ? process.argv[process.argv.indexOf("--dir") + 1] : undefined;
const MARK = ".mshr-signals-e2e";
const dir = dirArg ? reuse(dirArg) : mkdtempSync(join(tmpdir(), "mshr-signals-"));
function reuse(path) {
  if (existsSync(path) && readdirSync(path).length > 0 && !existsSync(join(path, MARK))) {
    throw new Error(`${path} is not empty and was not made by this script; give a new or empty folder`);
  }
  for (const f of existsSync(path) ? readdirSync(path) : []) rmSync(join(path, f), { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, MARK), "");
  return path;
}
const keep = process.argv.includes("--keep");
const worktree = process.argv.includes("--worktree");
const agentArg = process.argv.includes("--agent") ? process.argv[process.argv.indexOf("--agent") + 1] : undefined;
const real = agentArg !== undefined;
// 실제 에이전트용 지시문. 질문은 --file로 (셸 인자의 따옴표가 권한 확인을 부른다).
const ask = (q) =>
  `Before writing any code, ask the backend role this question and wait for the answer: write the question "${q}" to a file under .mshr/tmp/ with your file tool, then run msh ask --role backend --file <that file> --as <your member name> --wait. Use the answer in the code.`;
const task = {
  "u-api": real ? `Create src/users/api.js: a tiny in-memory users API (create, get). ${ask("What error format should API functions throw or return?")}` : "users api. FAKE: ask=backend:error format?; write=src/users/api.js",
  "t-api": real
    ? `Create src/todos/api.js: a tiny in-memory todos API (create, get), where each todo has an ownerId. ${ask("What format should ids have?")} Also create src/users/shared.js with a validateId(id) helper that both APIs can use, and use it from src/todos/api.js.`
    : "todos api. FAKE: ask=backend:id format?; write=src/todos/api.js; write=src/users/shared.js",
  "u-list": real ? "Add src/users/list.js exporting listUsers(store) that returns all users sorted by id." : "users list. FAKE: sleep=6; write=src/users/list.js",
  "u-edit": real ? "Add src/users/edit.js exporting renameUser(store, id, name)." : "users edit. FAKE: sleep=6; write=src/users/edit.js",
  "u-del": real ? "Add src/users/del.js exporting deleteUser(store, id)." : "users delete. FAKE: sleep=6; write=src/users/del.js",
  "i-db": real ? "Add src/infra/db.js exporting createStore() that returns { users: new Map(), todos: new Map() }." : "infra db. FAKE: write=src/infra/db.js",
};
const q = (s) => JSON.stringify(s);
const t0 = Date.now();
const at = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`.padStart(6);
const msh = (...args) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8" });
const sh = (cmd, ...args) => execFileSync(cmd, args, { cwd: dir, encoding: "utf8" });
const say = (line) => console.log(`${at()}  ${line}`);

sh("git", "init", "-q");
sh("git", "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init");
writeFileSync(
  join(dir, "mshr.yaml"),
  `version: 1
teams:
  users: { owns: ["src/users/**"] }
  todos: { owns: ["src/todos/**"] }
  infra: { owns: ["src/infra/**"] }
org: { maxMembers: 4, maxPerTeam: 3${worktree ? ", isolation: worktree" : ""} }
nodes:
  # 두 팀이 동시에 서로에게 묻고 답을 기다린다: 기다려도 풀리지 않는 질문
  u-api:   { agent: ${q(task["u-api"])}, team: users, role: backend }
  # todos 팀이 users 영역 파일을 고친다: 경계 침범
  t-api:   { agent: ${q(task["t-api"])}, team: todos, role: backend }
  # users에 일이 몰린다: todos 멤버는 놀고 users 대기 노드가 쌓인다
  u-list:  { agent: ${q(task["u-list"])}, team: users, role: backend, needs: [u-api, t-api] }
  u-edit:  { agent: ${q(task["u-edit"])}, team: users, role: backend, needs: [u-api, t-api] }
  u-del:   { agent: ${q(task["u-del"])}, team: users, role: backend, needs: [u-api, t-api] }
  # 멤버가 없는 팀
  i-db:    { agent: ${q(task["i-db"])}, team: infra, role: ops }
`,
);
msh("plan");
msh("run");
const agent = agentArg ?? `node ${FAKE}`;
const group = `mshr-signals-${process.pid}`;
msh("members", "up", "--team", "users", "--role", "backend", "--agent", agent, "--term", "tmux", "--group", group);
msh("members", "up", "--team", "todos", "--role", "backend", "--agent", agent, "--term", "tmux", "--group", group);
say(`planned 6 nodes (${worktree ? "worktree per member" : "one shared folder"}), members users-backend-1 and todos-backend-1 up`);

const seen = [];
const actions = [];
let done = false;
try {
  const deadline = Date.now() + (real ? 30 : 3) * 60_000;
  for (let round = 0; Date.now() < deadline && !done; round++) {
    const r = JSON.parse(msh("wait", "--timeout", "30", "--json"));
    if (r.reason === "org") {
      for (const s of r.signals) {
        seen.push({ at: at(), ...s });
        say(`signal ${s.kind}: ${JSON.stringify(s)}`);
        if (s.kind === "no-members" && s.team === "infra") {
          msh("members", "up", "--team", "infra", "--role", "ops", "--agent", agent, "--term", "tmux", "--group", group);
          actions.push(`${at()} members up --team infra --role ops`);
        } else if (s.kind === "stuck-ask") {
          // 리드가 직접 답한다. 같은 신호에 다른 질문이 함께 오면 하나에 답해도 교착이 풀린다.
          try {
            msh("next", s.node);
            msh("done", s.node, "--summary", "{ code, message } from the lead");
            actions.push(`${at()} answered ${s.node} itself`);
          } catch {
            // 그 사이 멤버가 가져갔다
          }
        } else if (s.kind === "imbalance") {
          for (const m of s.idle) {
            msh("move", m, "--team", s.team);
            actions.push(`${at()} move ${m} --team ${s.team}`);
          }
        } else if (s.kind === "boundary") {
          actions.push(`${at()} noted boundary on ${s.node}: ${s.files.map((f) => f.file).join(", ")}`);
        }
      }
    } else {
      say(`wait: ${r.reason}`);
      if (r.reason === "done") done = true;
      // idle: 아무도 일하지 않는데 노드가 남았다 (멤버가 모두 사라졌거나 막혔다). 성공으로 치지 않는다.
      if (r.reason === "idle") {
        const open = Object.values(r.nodes ?? {}).filter((n) => !["succeeded", "cached", "skipped"].includes(n.status));
        if (open.length === 0) done = true;
        else throw new Error(`stalled with nothing running:\n${msh("status")}\n${msh("org")}`);
      }
      if (r.reason === "failed") throw new Error(`a node failed:\n${msh("status")}`);
    }
  }
  const status = msh("status");
  console.log(`\n${status}`);
  console.log(`actions:\n  ${actions.join("\n  ")}`);
  if (!real) console.log(`\nmember log:\n${readFileSync(join(dir, ".mshr", "fake-members.log"), "utf8")}`);
  const kinds = new Set(seen.map((s) => (s.kind === "stuck-ask" && s.deadlock ? "stuck-ask(deadlock)" : s.kind)));
  const want = ["no-members", "stuck-ask(deadlock)", "imbalance", ...(worktree ? ["boundary"] : [])];
  const missing = want.filter((k) => !kinds.has(k));
  if (!done) throw new Error("the graph did not finish");
  if (real) {
    console.log(`signals seen: ${[...kinds].join(", ") || "none"}; not seen: ${missing.join(", ") || "none"}`);
    console.log(`events: ${join(dir, ".mshr", "events.jsonl")}`);
  } else if (missing.length > 0) throw new Error(`signals not seen: ${missing.join(", ")}`);
  const wrong = seen.filter((s) => s.kind === "boundary" && (s.node !== "t-api" || s.files.some((f) => f.file !== "src/users/shared.js")));
  if (wrong.length > 0 && !real) throw new Error(`boundary pointed at the wrong change: ${JSON.stringify(wrong)}`);
  if (worktree && !real && !existsSync(join(dir, "src/users/shared.js"))) throw new Error("member work was not applied to the main tree");
  say(`ok: saw ${[...kinds].join(", ")}`);
} finally {
  try {
    msh("members", "down");
  } catch {}
  try {
    sh("tmux", "kill-session", "-t", `=${group}`);
  } catch {}
  if (keep) console.log(`kept ${dir}`);
  else if (!dirArg) rmSync(dir, { recursive: true, force: true });
}
