import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, viewTask } from "./agent.js";
import { Refusal } from "./assign.js";
import { runWorker } from "./engine.js";
import { completeAgent } from "./agent.js";
import { joinSession, keptWorktrees, mergeTeams, loadMembers, memberWorktree, moveSession, startSessions, stopSessions } from "./session.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mshr-session-"));
  store = Store.init(root);
  git("init", "-q");
  writeFileSync(join(root, ".gitignore"), ".mshr\n.wt\n");
  writeFileSync(join(root, "a.txt"), "one\n");
  git("add", "-A");
  git("-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "init");
  process.env.MSHR_WORKTREES = join(root, ".wt");
  const graph: GraphSpec = {
    version: 1,
    teams: { t: { owns: ["**"] }, u: { owns: [] }, s: { owns: [], isolation: "shared" } },
    org: { isolation: "worktree" },
    nodes: { a: { agent: "do a", team: "t", role: "dev" }, b: { agent: "do b", team: "t", role: "dev" }, lead: { agent: "lead work" } },
  };
  store.append({ type: "plan", graph });
  await runWorker(store, { pollMs: 20 });
});
afterEach(() => {
  delete process.env.MSHR_WORKTREES;
  rmSync(root, { recursive: true, force: true });
});

const fakeTerminal = (opts: { fail?: boolean } = {}) => {
  const seen: { name: string; session: string; worktree?: string; existed: boolean; registered: boolean }[] = [];
  const closed: string[] = [];
  return {
    seen,
    closed,
    ops: {
      spawn: (who: { name: string; session: string; worktree?: string }) => {
        seen.push({ ...who, existed: who.worktree !== undefined && existsSync(join(who.worktree, ".git")), registered: loadMembers(store)[who.name]?.session === who.session });
        if (opts.fail) throw new Error("terminal app is gone");
        return `target-${who.name}`;
      },
      close: (t: string) => void closed.push(t),
    },
  };
};

describe("member sessions are owned by one module", () => {
  it("records the session and creates its worktree before the terminal starts, so the first claim has a workspace", () => {
    const term = fakeTerminal();
    const [who] = startSessions(store, { team: "t", roles: ["dev"], count: 1, term: "fake", group: "g" }, term.ops).started;
    expect(term.seen[0]).toMatchObject({ registered: true, existed: true, worktree: memberWorktree(store, who!) });
    // 터미널이 띄워진 직후(대상 기록 전이라도) 그 세션으로 받으면 작업 공간이 배정에 기록된다.
    const task = claimNext(store, { member: who! })!;
    expect(task.workspace).toBe(memberWorktree(store, who!));
    expect(deriveState(store.events()).nodes.get(task.id)).toMatchObject({ claimWorkspace: memberWorktree(store, who!), claimSession: who!.session });
  });

  it("rolls back the reservation and removes the worktree when the terminal cannot start", () => {
    const term = fakeTerminal({ fail: true });
    expect(() => startSessions(store, { team: "t", roles: ["dev"], count: 1, term: "fake", group: "g" }, term.ops)).toThrow(/terminal app is gone/);
    expect(loadMembers(store)).toEqual({});
    expect(existsSync(term.seen[0]!.worktree!)).toBe(false);
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("refuses an old terminal without changing the new session's team or roles", () => {
    const old = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    stopSessions(store, { names: ["m"] }, () => {});
    const fresh = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    expect(() => joinSession(store, old, { team: "u", roles: ["ops"] })).toThrow(Refusal);
    expect(loadMembers(store)["m"]).toMatchObject({ session: fresh.session, team: "t", roles: ["dev"] });
    // 세션 id 없이 살아 있는 이름을 다시 등록할 수도 없다.
    expect(() => joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] })).toThrow(/already registered by another session/);
  });

  it("shows the claim token only to the session that holds the assignment", () => {
    const old = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    stopSessions(store, { names: ["m"] }, () => {});
    const fresh = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    const task = claimNext(store, { member: fresh })!;
    expect(viewTask(store, task.id, fresh).task.claim).toBe(task.claim);
    expect(viewTask(store, task.id, old).task.claim).toBeUndefined(); // 이름이 같아도 옛 터미널은 못 본다
    expect(viewTask(store, task.id, { name: "m" }).task.claim).toBeUndefined(); // 세션 id 없이는 못 본다
    expect(viewTask(store, task.id).task.claim).toBeUndefined(); // 리드의 배정이 아니다
    const mine = claimNext(store, { only: "lead" })!;
    expect(viewTask(store, "lead").task.claim).toBe(mine.claim);
    expect(viewTask(store, "lead", fresh).task.claim).toBeUndefined();
  });

  it("keeps unapplied changes as a ref when a stopped or replaced session's worktree is removed", () => {
    const first = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    const task = claimNext(store, { member: first })!;
    writeFileSync(join(task.workspace!, "a.txt"), "one\nunfinished\n");
    const { released } = stopSessions(store, { names: ["m"] }, () => {});
    expect(released).toEqual([task.id]);
    expect(existsSync(task.workspace!)).toBe(false);
    const kept = git("for-each-ref", "--format=%(objectname)", `refs/mshr/kept/${first.session}/`).trim();
    expect(git("show", `${kept}:a.txt`)).toBe("one\nunfinished\n");
  });

  it("revokes and cleans up a dead session when its name is registered again", () => {
    const first = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    const task = claimNext(store, { member: first })!;
    // 맞추기가 터미널이 사라진 것을 보고 dead로 표시했다고 하자 (배정 회수가 늦었더라도).
    const members = loadMembers(store);
    members["m"]!.state = "dead";
    writeFileSync(join(store.dir, "members.json"), JSON.stringify(members));
    const second = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    expect(second.session).not.toBe(first.session);
    expect(deriveState(store.events()).nodes.get(task.id)?.status).toBe("ready");
    expect(existsSync(task.workspace!)).toBe(false);
    expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
  });

  it("refuses a registry written without session ids instead of treating them as the lead", () => {
    writeFileSync(join(store.dir, "members.json"), JSON.stringify({ m: { team: "t", roles: ["dev"], state: "idle", lastSeen: new Date().toISOString() } }));
    expect(() => loadMembers(store)).toThrow(/older msh/);
    expect(() => claimNext(store, { member: { name: "m", session: undefined as unknown as string } })).toThrow(/older msh/);
  });

  it("keeps the worktree and says where it is when its unapplied work cannot be saved", () => {
    const first = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    const task = claimNext(store, { member: first })!;
    writeFileSync(join(task.workspace!, "a.txt"), "one\nunfinished\n");
    const gitDir = execFileSync("git", ["rev-parse", "--git-dir"], { cwd: task.workspace!, encoding: "utf8" }).trim();
    writeFileSync(resolve(task.workspace!, gitDir, "index.lock"), ""); // 다른 git이 쓰는 중
    const { warnings } = stopSessions(store, { names: ["m"] }, () => {});
    expect(warnings.join("\n")).toContain(`kept the worktree ${task.workspace}`);
    expect(existsSync(join(task.workspace!, "a.txt"))).toBe(true);
    expect(keptWorktrees(store)).toMatchObject([{ name: "m", session: first.session, path: task.workspace }]);
    // 고친 뒤 같은 명령을 다시 하면 (멤버 기록은 이미 없어도) 남겨 둔 worktree를 다시 정리한다.
    rmSync(resolve(task.workspace!, gitDir, "index.lock"));
    expect(stopSessions(store, { names: ["m"] }, () => {}).warnings).toEqual([]);
    expect(existsSync(task.workspace!)).toBe(false);
    expect(keptWorktrees(store)).toEqual([]);
    const kept = git("for-each-ref", "--format=%(objectname)", `refs/mshr/kept/${first.session}/`).trim();
    expect(git("show", `${kept}:a.txt`)).toBe("one\nunfinished\n");
  });

  it("pins a commit that could not be applied when done reports it, so it survives the worktree", () => {
    const first = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] }).ref;
    const task = claimNext(store, { member: first })!;
    writeFileSync(join(task.workspace!, "a.txt"), "mine\n");
    writeFileSync(join(root, "a.txt"), "theirs\n"); // 본 트리가 그 사이 같은 줄을 바꿈
    const r = completeAgent(store, task.id, { claim: task.claim!, summary: "done" });
    const ref = /\((refs\/mshr\/kept\/[^)]+)\)/.exec(r.failed ?? "")?.[1];
    expect(ref).toBeDefined();
    stopSessions(store, { names: ["m"] }, () => {});
    expect(existsSync(task.workspace!)).toBe(false);
    expect(git("show", `${ref}:a.txt`)).toBe("mine\n");
  });

  it("refuses to move a session to a team that works in a different place than its terminal", () => {
    const { ref } = joinSession(store, { name: "m" }, { team: "t", roles: ["dev"] });
    expect(loadMembers(store)["m"]!.workspace).toBe("worktree");
    expect(() => moveSession(store, "m", "s")).toThrow(/cannot switch/);
    expect(() => joinSession(store, ref, { team: "s" })).toThrow(/cannot switch/);
    expect(() => mergeTeams(store, "t", "s")).toThrow(/cannot switch/);
    expect(deriveState(store.events()).graph!.teams!["t"]).toBeDefined(); // 거절하면 그래프도 그대로
    expect(moveSession(store, "m", "u")).toEqual({ deferred: false }); // 같은 격리 방식이면 옮긴다
    expect(loadMembers(store)["m"]).toMatchObject({ team: "u", workspace: "worktree" });
  });
});
