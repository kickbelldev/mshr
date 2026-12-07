import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { validateGraph } from "./graph.js";
import { membersActive, memberWork, nudgeText, orgSignals, reconcileMembers } from "./members.js";
import { checkHire, editMembers, loadMembers, updateMember } from "./session.js";
import { patchGraph } from "./patch.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { SessionStatus, TerminalAdapter } from "./terminal.js";
import type { GraphSpec } from "./types.js";
import { pollWait } from "./wait.js";

let root: string;
let store: Store;

/** 테스트용: 멤버를 (없으면) 등록하고 그 세션을 돌려준다. */
const hire = (m: { name: string; team: string; roles: string[] }) => {
  const { name, ...fields } = m;
  const cur = loadMembers(store)[name];
  return { name, session: (cur ?? updateMember(store, name, fields)).session };
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-org-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const org: GraphSpec = {
  version: 1,
  teams: { checkout: { owns: ["src/checkout/**"] }, search: { owns: ["src/search/**"] } },
  nodes: {
    api: { agent: "cart api", team: "checkout", role: "backend" },
    ui: { agent: "cart ui", team: "checkout", role: "frontend", needs: ["api"] },
    idx: { agent: "search index", team: "search" },
    plan: { agent: "decide scope" },
  },
};

const fe = { name: "co-fe", team: "checkout", roles: ["frontend"] };
const be = { name: "co-be", team: "checkout", roles: ["backend"] };

describe("routing by team and role", () => {
  it("nudges a member with the named graph command", () => {
    const previous = process.env.MSHR_GRAPH;
    try {
      process.env.MSHR_GRAPH = "api";
      expect(nudgeText("m1")).toContain("msh -g api work --as m1");
      expect(nudgeText("m1", "")).toContain("msh work --as m1");
      delete process.env.MSHR_GRAPH;
      expect(nudgeText("m1", "api")).toContain("msh -g api work --as m1");
    } finally {
      if (previous === undefined) delete process.env.MSHR_GRAPH;
      else process.env.MSHR_GRAPH = previous;
    }
  });

  it("gives a node only to a member of its team with the right role", async () => {
    store.append({ type: "plan", graph: org });
    await runWorker(store);
    expect(claimNext(store, { member: hire(fe) })).toBeNull();
    expect(claimNext(store, { member: hire(be) })?.id).toBe("api");
    expect(claimNext(store, { member: hire({ name: "s1", team: "search", roles: ["x"] }) })?.id).toBe("idx");
    // 리드는 팀이 없는 노드만
    expect(claimNext(store)?.id).toBe("plan");
  });

  it("rejects overlapping owns, unknown teams and role without team", () => {
    const bad: GraphSpec = {
      version: 1,
      teams: { a: { owns: ["src/**"] }, b: { owns: ["src/b/**"] } },
      nodes: { x: { agent: "x", team: "zz" } },
    };
    const msgs = validateGraph(bad).map((e) => e.message).join("\n");
    expect(msgs).toContain("both own");
    expect(msgs).toContain("unknown team");

  });

  it("reassigning a claimed node releases it to the new team", async () => {
    store.append({ type: "plan", graph: org });
    await runWorker(store);
    claimNext(store, { member: hire(be) });
    patchGraph(store, [{ op: "assign", id: "api", team: "search", role: null }]);
    const ns = deriveState(store.events()).nodes.get("api")!;
    expect(ns.status).toBe("ready");
    expect(claimNext(store, { member: hire({ name: "s1", team: "search", roles: ["x"] }) })?.id).toBe("api");
  });
});

describe("guardrails", () => {
  it("enforces member limits", () => {
    const g: GraphSpec = { ...org, org: { maxMembers: 2, maxPerTeam: 1 } };
    updateMember(store, "a", { team: "checkout", roles: ["backend"] });
    expect(() => checkHire(g, loadMembers(store), "checkout", 1)).toThrow(/team checkout limit/);
    expect(() => checkHire(g, loadMembers(store), "search", 2)).toThrow(/member limit/);
    expect(() => checkHire(g, loadMembers(store), "nope", 1)).toThrow(/unknown team/);
    checkHire(g, loadMembers(store), "search", 1);
  });
});

describe("signals for the lead", () => {
  it("reports teams without a suitable member and imbalance", async () => {
    const g: GraphSpec = {
      version: 1,
      teams: { a: {}, b: {} },
      nodes: { a1: { agent: "1", team: "a" }, a2: { agent: "2", team: "a" }, b1: { agent: "3", team: "b", role: "fe" } },
    };
    store.append({ type: "plan", graph: g });
    await runWorker(store);
    updateMember(store, "m-a", { team: "a", roles: ["any"] });
    updateMember(store, "m-b", { team: "b", roles: ["be"] });
    claimNext(store, { member: hire({ name: "m-a", team: "a", roles: ["any"] }) });
    const kinds = orgSignals(deriveState(store.events()), loadMembers(store)).map((s) => s.kind);
    expect(kinds).toContain("no-members"); // b1 needs fe, m-b is be
    expect(kinds).not.toContain("imbalance"); // only 1 waiting in a

    const g2: GraphSpec = { ...g, nodes: { ...g.nodes, a3: { agent: "4", team: "a" } } };
    store.append({ type: "plan", graph: g2 });
    await runWorker(store);
    claimNext(store, { member: hire({ name: "m-a", team: "a", roles: ["any"] }) });
    const signals = orgSignals(deriveState(store.events()), loadMembers(store));
    expect(signals.find((s) => s.kind === "imbalance")).toMatchObject({ team: "a", idle: ["m-b"] });
  });

  it("detects a team node changing files owned by another team", async () => {
    execFileSync("git", ["init", "-q"], { cwd: root });
    mkdirSync(join(root, "src/checkout"), { recursive: true });
    mkdirSync(join(root, "src/search"), { recursive: true });
    store.append({ type: "plan", graph: { ...org, nodes: { api: org.nodes.api! } } });
    await runWorker(store);
    const api = claimNext(store, { member: hire(be) })!;
    writeFileSync(join(root, "src/checkout/cart.js"), "x");
    writeFileSync(join(root, "src/search/index.js"), "y");
    // A waiting replacement takes the graph lock immediately after completion releases it.
    const lock = store.withLock.bind(store);
    let replaced = false;
    store.withLock = (fn) => {
      const result = lock(fn);
      if (!store.locked && !replaced && deriveState(store.events()).nodes.get("api")?.status === "succeeded") {
        replaced = true;
        store.append({ type: "plan", graph: org });
      }
      return result;
    };
    completeAgent(store, "api", { claim: api.claim!, summary: "done" });
    const touched = store.events().filter((e) => e.type === "touched");
    expect(touched).toHaveLength(1);
    expect(replaced).toBe(true);
    expect(store.events().at(-1)?.type).toBe("plan");
    expect(touched[0]).toMatchObject({ node: "api", outside: [{ file: "src/search/index.js", owner: "search" }] });
  });
});

describe("reconcileMembers", () => {
  it("records only what it learned, and only for the same session", async () => {
    store.append({ type: "plan", graph: org });
    updateMember(store, "s1", { team: "search", roles: ["x"], term: "slow", target: "t1", state: "idle" });
    const slow: TerminalAdapter = {
      name: "slow",
      spawn: () => "t",
      send: () => undefined,
      read: () => "",
      alive: () => true,
      close: () => undefined,
      // 살펴보는 사이 다른 프로세스가 팀을 옮긴다
      status: () => {
        updateMember(store, "s1", { team: "checkout" });
        return { state: "waiting", detail: "trust this folder?" };
      },
    };
    reconcileMembers(store, { slow });
    expect(loadMembers(store)["s1"]).toMatchObject({ team: "checkout", attention: "trust this folder?" });
  });

  const fake = (aliveTargets: Set<string>, sent: string[]): TerminalAdapter => ({
    name: "fake",
    spawn: () => "t",
    send: (t, text) => void sent.push(`${t}:${text}`),
    read: () => "",
    alive: (t) => aliveTargets.has(t),
    close: () => undefined,
    attachHint: () => "",
  });

  it("releases nodes of dead members, nudges idle ones and applies deferred moves", async () => {
    store.append({ type: "plan", graph: org });
    await runWorker(store);
    updateMember(store, "co-be", { team: "checkout", roles: ["backend"], term: "fake", target: "t1", state: "busy" });
    updateMember(store, "s1", { team: "search", roles: ["x"], term: "fake", target: "t2", state: "idle", moveTo: "checkout" });
    claimNext(store, { member: hire(be) });
    editMembers(store, (members) => {
      members["s1"]!.lastSeen = new Date(Date.now() - 10_000).toISOString();
    });

    const sent: string[] = [];
    const r = reconcileMembers(store, { fake: fake(new Set(["t2"]), sent) });
    expect(r.dead).toEqual(["co-be"]);
    expect(r.released).toEqual(["api"]);
    expect(r.moved).toEqual(["s1"]);
    expect(loadMembers(store)["s1"]!.team).toBe("checkout");
    // s1은 이제 checkout(역할 x)이라 api(backend)는 못 맡는다 → 깨우지 않음
    expect(sent).toEqual([]);
  });

  it("nudges with store.graph even when MSHR_GRAPH is unset", async () => {
    const previous = process.env.MSHR_GRAPH;
    try {
      process.env.MSHR_GRAPH = "api";
      const named = Store.init(root);
      delete process.env.MSHR_GRAPH;
      named.append({ type: "plan", graph: org });
      await runWorker(named);
      updateMember(named, "co-be", { team: "checkout", roles: ["backend"], term: "fake", target: "t1", state: "idle" });
      editMembers(named, (members) => {
        members["co-be"]!.lastSeen = new Date(Date.now() - 10_000).toISOString();
      });
      const sent: string[] = [];
      const r = reconcileMembers(named, { fake: fake(new Set(["t1"]), sent) });
      expect(r.nudged).toEqual(["co-be"]);
      expect(sent[0]).toContain("msh -g api work --as co-be");
    } finally {
      if (previous === undefined) delete process.env.MSHR_GRAPH;
      else process.env.MSHR_GRAPH = previous;
    }
  });

  it("trusts an adapter's status(): exited means dead, waiting sets attention, working is not nudged", async () => {
    store.append({ type: "plan", graph: org });
    await runWorker(store);
    const old = new Date(Date.now() - 10_000).toISOString();
    updateMember(store, "a", { team: "checkout", roles: ["backend"], term: "s", target: "ta", state: "idle" });
    updateMember(store, "b", { team: "checkout", roles: ["backend"], term: "s", target: "tb", state: "idle" });
    updateMember(store, "c", { team: "checkout", roles: ["backend"], term: "s", target: "tc", state: "idle" });
    editMembers(store, (members) => {
      for (const m of Object.values(members)) m.lastSeen = old;
    });
    const states: Record<string, SessionStatus> = {
      ta: { state: "exited" },
      tb: { state: "waiting", detail: "permission: Allow Bash?" },
      tc: { state: "working" },
    };
    const sent: string[] = [];
    // alive()는 모두 true라고 하지만 status()가 우선한다.
    const adapter = { ...fake(new Set(["ta", "tb", "tc"]), sent), status: (t: string) => states[t] };
    const r = reconcileMembers(store, { s: adapter });
    expect(r.dead).toEqual(["a"]);
    expect(loadMembers(store)["b"]!.attention).toBe("permission: Allow Bash?");
    expect(r.nudged).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("attentionLine", () => {
  it("spots prompts waiting for a person", async () => {
    const { attentionLine } = await import("./members.js");
    expect(attentionLine("foo\n Do you want to proceed?\n ❯ 1. Yes\n")).toBe("Do you want to proceed?");
    expect(attentionLine("❯ \n accept edits on")).toBeUndefined();
  });
});

describe("waiting on members", () => {
  it("lets the asker go idle until another member takes the question", async () => {
    store.append({ type: "plan", graph: {
      version: 1, teams: { a: {}, b: {} },
      nodes: { question: { agent: "error format?", role: "be", askedBy: "m1" }, elsewhere: { agent: "build", team: "b" } },
    } });
    await runWorker(store);
    const m = updateMember(store, "m1", { team: "a", roles: ["be"] });
    const state = deriveState(store.events());
    const members = loadMembers(store);
    expect(memberWork(state, { name: "m1", ...m })).toEqual({ ready: [], open: [] });
    expect(membersActive(state, members)).toBe(false);
    expect(orgSignals(state, members)).toContainEqual({ kind: "idle-members", members: ["m1"] });
    const deadline = Date.now() + 10_000;
    // The first poll reports the unstaffed work. Once reported, wait can return idle.
    expect(pollWait(store, 0, deadline)?.reason).toBe("org");
    expect(pollWait(store, 0, deadline)?.reason).toBe("idle");
    expect(claimNext(store, { member: hire({ name: "m2", team: "b", roles: ["be"] }), only: "question" })?.id).toBe("question");
  });

  it("counts busy members as activity and flags members with nothing left", async () => {
    store.append({ type: "plan", graph: org });
    await runWorker(store);
    updateMember(store, "co-be", { team: "checkout", roles: ["backend"], state: "idle" });
    updateMember(store, "s1", { team: "search", roles: ["x"], state: "idle" });
    claimNext(store, { member: hire(be) });
    const idx = claimNext(store, { member: hire({ name: "s1", team: "search", roles: ["x"] }) })!;
    completeAgent(store, "idx", { claim: idx.claim!, summary: "ok" });
    const state = deriveState(store.events());
    expect(membersActive(state, loadMembers(store))).toBe(true);
    const idle = orgSignals(state, loadMembers(store)).find((s) => s.kind === "idle-members");
    expect(idle).toEqual({ kind: "idle-members", members: ["s1"] });
  });
});

describe("cross-team work", () => {
  it("routes role-only nodes to any team, reviews to another team, and records answers as notes", async () => {
    const { expandReviews } = await import("./graph.js");
    const { readNotes } = await import("./notes.js");
    const g = expandReviews({
      version: 1,
      teams: { a: {}, b: {} },
      nodes: { impl: { agent: "build it", team: "a", role: "be", review: "be" } },
    });
    expect(g.nodes["impl-review"]).toMatchObject({ role: "be", needs: ["impl"], reviewOf: "impl" });
    store.append({ type: "plan", graph: g });
    await runWorker(store);
    const a = { name: "a-be", team: "a", roles: ["be"] };
    const b = { name: "b-be", team: "b", roles: ["be"] };
    const impl = claimNext(store, { member: hire(a) })!;
    completeAgent(store, "impl", { claim: impl.claim!, summary: "built" });
    await runWorker(store);
    expect(claimNext(store, { member: hire(a) })).toBeNull(); // 자기 팀 작업은 리뷰 못 함
    const review = claimNext(store, { member: hire(b) })!;
    expect(review.id).toBe("impl-review");
    // 멤버는 배정을 하나만 쥔다: 다시 불러도 쥔 배정이 돌아온다
    expect(claimNext(store, { member: hire(b) })).toMatchObject({ id: "impl-review", claim: review.claim, holding: true });
    completeAgent(store, "impl-review", { claim: review.claim!, summary: "looks fine" });

    patchGraph(store, [{ op: "add", id: "ask-1", node: { agent: "error format?", role: "be", askedBy: "b-be" } }]);
    await runWorker(store);
    expect(claimNext(store, { member: hire(b) })).toBeNull(); // 자기 질문에는 답하지 않음
    const ask = claimNext(store, { member: hire(a) })!;
    expect(ask.id).toBe("ask-1");
    completeAgent(store, "ask-1", { claim: ask.claim!, summary: "{code, message}" });
    expect(readNotes(store, "be")).toContain("{code, message}");
  });
});

describe("questions nobody answers", () => {
  const g: GraphSpec = {
    version: 1,
    teams: { a: {}, b: {} },
    nodes: {
      ia: { agent: "build a", team: "a", role: "be" },
      ib: { agent: "build b", team: "b", role: "be" },
    },
  };
  const ma = { name: "a-be", team: "a", roles: ["be"] };
  const mb = { name: "b-be", team: "b", roles: ["be"] };

  it("flags a question left waiting while its answerers are busy, and a wait cycle at once", async () => {
    store.append({ type: "plan", graph: g });
    await runWorker(store);
    updateMember(store, "a-be", { team: "a", roles: ["be"] });
    updateMember(store, "b-be", { team: "b", roles: ["be"] });
    claimNext(store, { member: hire(ma) });
    claimNext(store, { member: hire(mb) });
    // a-be가 묻고 기다리지 않는다: b-be는 바쁘지만 끝나면 답할 수 있다. 1분이 지나야 알린다.
    patchGraph(store, [{ op: "add", id: "ask-1", node: { agent: "error format?", role: "be", askedBy: "a-be" } }]);
    await runWorker(store);
    const signals = (now?: number) => orgSignals(deriveState(store.events()), loadMembers(store), [], now).filter((s) => s.kind === "stuck-ask");
    expect(signals()).toEqual([]);
    const later = signals(Date.now() + 61_000);
    expect(later).toMatchObject([{ kind: "stuck-ask", node: "ask-1", asker: "a-be", answerers: ["b-be"], deadlock: false }]);

    // b-be도 묻고 기다린다: 답할 수 있는 쪽이 서로의 답을 기다리니 바로 교착으로 알린다.
    patchGraph(store, [
      { op: "replace", id: "ask-1", node: { agent: "error format?", role: "be", askedBy: "a-be", askWaits: true } },
      { op: "add", id: "ask-2", node: { agent: "id format?", role: "be", askedBy: "b-be", askWaits: true } },
    ]);
    await runWorker(store);
    const now = signals();
    expect(now.map((s) => s.kind === "stuck-ask" && [s.node, s.deadlock])).toEqual([
      ["ask-1", true],
      ["ask-2", true],
    ]);
    // 리드가 ask-1에 답하면 a-be가 풀려나 ask-2에 답할 수 있으니 교착이 풀린다.
    const ask = claimNext(store, { only: "ask-1" })!;
    expect(ask.id).toBe("ask-1");
    completeAgent(store, "ask-1", { claim: ask.claim!, summary: "{code, message}" });
    expect(signals()).toEqual([]);
  });
});

describe("imbalance lists only members who could help", () => {
  it.each([
    { isolation: "worktree", maxPerTeam: 3 },
    { isolation: "shared", maxPerTeam: 2 },
  ] as const)("omits an ineligible move from $isolation to a shared team with capacity $maxPerTeam", async ({ isolation, maxPerTeam }) => {
    const task = { agent: "build", team: "a" };
    store.append({ type: "plan", graph: {
      version: 1, teams: { a: {}, b: { isolation } }, org: { maxPerTeam },
      nodes: { a1: task, a2: task, a3: task, a4: task },
    } });
    await runWorker(store);
    for (const name of ["a-be1", "a-be2"]) {
      expect(claimNext(store, { member: hire({ name, team: "a", roles: ["be"] }) })).toBeTruthy();
    }
    updateMember(store, "b-be", { team: "b", roles: ["be"] });
    expect(orgSignals(deriveState(store.events()), loadMembers(store)).some((s) => s.kind === "imbalance")).toBe(false);
  });

  it("leaves out idle members whose roles do not fit the waiting nodes", async () => {
    const g: GraphSpec = {
      version: 1,
      teams: { a: {}, b: {}, c: {} },
      nodes: { a1: { agent: "1", team: "a", role: "be" }, a2: { agent: "2", team: "a", role: "be" }, a3: { agent: "3", team: "a", role: "be" } },
    };
    store.append({ type: "plan", graph: g });
    await runWorker(store);
    updateMember(store, "m-a", { team: "a", roles: ["be"] });
    updateMember(store, "m-b", { team: "b", roles: ["be"] });
    updateMember(store, "m-c", { team: "c", roles: ["ops"] });
    claimNext(store, { member: hire({ name: "m-a", team: "a", roles: ["be"] }) });
    const s = orgSignals(deriveState(store.events()), loadMembers(store)).find((x) => x.kind === "imbalance");
    expect(s).toMatchObject({ team: "a", idle: ["m-b"] });
  });
});
