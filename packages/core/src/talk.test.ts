import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { claimForClient, readyLeadNodes, type ClientConnector } from "./client.js";
import { readCursor } from "./cursor.js";
import { runWorker } from "./engine.js";
import { applyEdits } from "./graph-edits.js";
import { orgSignals } from "./members.js";
import { answerMessage, deferAnswer, handBack, inboxReady, leadMessages, readInbox, sendMessage } from "./talk.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import { pollWait } from "./wait.js";

let root: string;
let store: Store;
let a: string;
let b: string;
const state = () => deriveState(store.events());
const wait = () => pollWait(store, readCursor(store), 0)!;
const ask = (token: string, to: string, text = "which one?") => sendMessage(store, to, text, { token, question: true });

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mshr-talk-"));
  store = Store.init(root);
  store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" }, b: { agent: "B" }, later: { agent: "C", needs: ["a"] }, check: { run: "true", needs: ["a"] } } } });
  await runWorker(store);
  [a, b] = claimForClient(store, "codex").map((t) => t.claim) as [string, string];
  wait();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("a worker and the lead", () => {
  it("wakes the lead once with the question and brings the answer back", () => {
    const { id } = ask(a, "lead");
    expect(inboxReady(state(), a)).toBe(false);
    const r = wait();
    expect(r.reason).toBe("message");
    expect(r.messages).toMatchObject([{ id, from: "a", question: true, text: "which one?", answer: `msh answer ${id} "..."` }]);
    expect(JSON.stringify(r.messages)).not.toContain(a);
    // 사용자에게 묻는 동안에는 다시 깨우지 않지만, 기다리는 질문은 계속 보인다.
    expect(wait()).toMatchObject({ reason: "timeout", messages: [{ id }] });
    answerMessage(store, id, "the first");
    expect(inboxReady(state(), a)).toBe(true);
    expect(readInbox(store, a).items).toEqual([{ id, kind: "answer", from: "lead", text: "the first", asked: "which one?" }]);
    expect(readInbox(store, a).items).toEqual([]);
    expect(leadMessages(state())).toEqual([]);
    expect(() => answerMessage(store, id, "again")).toThrow(/already answered: the first/);
  });

  it("marks questions the user has to decide", () => {
    ask(a, "user");
    expect(wait().messages).toMatchObject([{ user: true, from: "a" }]);
    expect(() => sendMessage(store, "user", "hi", { token: a })).toThrow(/only the lead/);
  });

  it("keeps a question unread when the lead is woken for a ready node first", async () => {
    completeAgent(store, "a", { claim: a, summary: "done" });
    await runWorker(store);
    ask(b, "lead");
    expect(wait().reason).toBe("agent");
    claimForClient(store, "codex");
    expect(wait().reason).toBe("message");
  });

  it("does not report a long-held node while its worker waits for the lead", () => {
    const later = Date.now() + 60 * 60_000;
    const held = () => orgSignals(state(), {}, [], later).filter((s) => s.kind === "long-claim").map((s) => s.node);
    expect(held()).toEqual(["a", "b"]);
    ask(a, "lead");
    expect(held()).toEqual(["b"]);
  });

  it("gives the lead's word to a working step before it can finish, and to a later step when it starts", async () => {
    sendMessage(store, "a", "use tabs");
    sendMessage(store, "later", "skip the docs");
    const first = completeAgent(store, "a", { claim: a, summary: "done" });
    expect(first.unread?.items).toMatchObject([{ kind: "message", from: "lead", text: "use tabs" }]);
    expect(state().nodes.get("a")!.status).toBe("claimed");
    expect(completeAgent(store, "a", { claim: a, summary: "done" })).toEqual({});
    await runWorker(store);
    expect(claimForClient(store, "codex")[0]!.prompt).toContain("## Messages about this step\nFrom the lead: skip the docs");
    expect(() => sendMessage(store, "a", "too late")).toThrow(/already ended/);
    expect(() => sendMessage(store, "check", "x")).toThrow(/no agent step/);
  });
});

describe("workers among themselves", () => {
  it("answers each other without the lead, even when both wait", () => {
    const qa = ask(a, "b").id;
    const qb = ask(b, "a").id;
    // 서로 기다려도 상대의 질문이 기다림을 끝낸다.
    expect(inboxReady(state(), a) && inboxReady(state(), b)).toBe(true);
    expect(readInbox(store, b)).toMatchObject({ items: [{ id: qa, kind: "question", from: "a" }], waitingFor: [{ id: qb, on: "a" }], working: [{ id: "a" }] });
    expect(readInbox(store, b).unanswered).toMatchObject([{ id: qa }]);
    expect(() => answerMessage(store, qa, "mine", a)).toThrow(/not asked to you/);
    answerMessage(store, qa, "from b", b);
    expect(readInbox(store, a).items).toMatchObject([{ id: qb, kind: "question" }, { id: qa, kind: "answer", from: "b", text: "from b" }].sort((x, y) => x.id.localeCompare(y.id)));
    expect(wait().reason).toBe("timeout");
  });

  it("tells every other worker, not itself", () => {
    expect(sendMessage(store, "all", "renamed parse()", { token: a }).to).toEqual(["b"]);
    expect(readInbox(store, a).items).toEqual([]);
    expect(readInbox(store, b).items).toMatchObject([{ kind: "message", from: "a" }]);
  });

  it("passes a question on to the lead when nobody works on the step, or its worker leaves", async () => {
    expect(ask(a, "later").forLead).toBe(true);
    expect(wait().messages).toMatchObject([{ to: "later" }]);
    const { id, forLead } = ask(a, "b", "second");
    expect(forLead).toBe(false);
    expect(wait().reason).toBe("timeout");
    completeAgent(store, "b", { claim: b });
    completeAgent(store, "b", { claim: b });
    const r = wait();
    expect(r.reason).toBe("message");
    expect(r.messages.map((m) => m.id)).toContain(id);
  });

  it("closes a question when the one who asked is gone", () => {
    const { id } = ask(a, "lead");
    applyEdits(store, [{ op: "rerun", id: "a" }]);
    expect(leadMessages(state())).toEqual([]);
    expect(() => answerMessage(store, id, "x")).toThrow(/closed/);
    expect(() => ask(a, "lead")).toThrow(/no longer hold/);
  });
});

describe("an answer that has to wait", () => {
  it("keeps the question open after a promise, and holds the one who promised back once", () => {
    const { id } = ask(b, "a");
    const mine = ask(a, "user").id;
    readInbox(store, a);
    expect(() => deferAnswer(store, id, "later", b)).toThrow(/not asked to you/);
    deferAnswer(store, id, "when the user picks", a);
    // 약속은 한 번 전하고, 그 뒤로는 답을 기다린다.
    expect(inboxReady(state(), b)).toBe(true);
    expect(readInbox(store, b)).toMatchObject({ items: [{ id, kind: "later", from: "a", text: "when the user picks" }], waitingFor: [{ id, on: "a" }] });
    expect(inboxReady(state(), b)).toBe(false);
    answerMessage(store, mine, "blue");
    expect(readInbox(store, a)).toMatchObject({ items: [{ id: mine }], unanswered: [{ id, promised: "when the user picks" }] });
    expect(completeAgent(store, "a", { claim: a }).unread).toMatchObject({ items: [], unanswered: [{ id }] });
    expect(state().nodes.get("a")!.status).toBe("claimed");
    answerMessage(store, id, "blue", a);
    expect(completeAgent(store, "a", { claim: a })).toEqual({});
    expect(readInbox(store, b).items).toEqual([{ id, kind: "answer", from: "a", text: "blue", asked: "which one?", ended: true }]);
  });

  it("goes to the lead, with the promise, when the step ends anyway", () => {
    const { id } = ask(b, "a");
    deferAnswer(store, id, "when the user picks", a);
    completeAgent(store, "a", { claim: a });
    expect(wait().reason).toBe("timeout");
    expect(completeAgent(store, "a", { claim: a })).toEqual({});
    expect(wait()).toMatchObject({ messages: [{ id, from: "b", to: "a", promised: "when the user picks" }] });
    expect(readInbox(store, b).waitingFor).toEqual([{ id, on: "lead" }]);
    answerMessage(store, id, "blue");
    expect(readInbox(store, b).items).toMatchObject([{ kind: "answer", from: "lead", text: "blue" }]);
  });

  it("reminds a step of what it told others while its own question was open", () => {
    const before = ask(b, "a", "before?").id;
    answerMessage(store, before, "settled", a);
    const mine = ask(a, "user").id;
    const { id } = ask(b, "a", "which color?");
    answerMessage(store, id, "I will tell you once it is decided", a);
    answerMessage(store, mine, "blue");
    const told = [{ id, to: "b", asked: "which color?", text: "I will tell you once it is decided" }];
    expect(readInbox(store, a).items).toMatchObject([{ id: mine, kind: "answer", toldMeanwhile: told }]);
    expect(readInbox(store, a).items).toEqual([]);
  });

  it("passes the reminder on to the next worker when the step was put back", () => {
    const { id } = ask(b, "a", "which color?");
    ask(a, "user", "blue or red?");
    answerMessage(store, id, "I will tell you", a);
    handBack(store, a);
    answerMessage(store, "m2", "blue");
    expect(claimForClient(store, "codex")[0]!.prompt).toContain("it told b (which had asked: which color?): I will tell you");
  });
});

describe("handing a step back until it is answered", () => {
  it("holds the node, then gives the question and answer to the next worker", () => {
    completeAgent(store, "b", { claim: b });
    const { id } = sendMessage(store, "lead", "v1 or v2?", { token: a, question: true, handBack: true });
    expect(state().nodes.get("a")!.status).toBe("ready");
    expect(readyLeadNodes(state())).toEqual([]);
    expect(claimNext(store, { only: "a" })).toBeNull();
    expect(wait().reason).toBe("message");
    // 이것만 남았으면 idle이 아니라 이 질문을 다시 알린다.
    expect(wait()).toMatchObject({ reason: "message", messages: [{ id, handedBack: true }] });
    expect(answerMessage(store, id, "v2")).toEqual({ asker: "a", handedBack: true });
    expect(wait().reason).toBe("agent");
    const [task] = claimForClient(store, "codex");
    expect(task!.prompt).toContain("An earlier worker on this step asked: v1 or v2?\nAnswer from the lead: v2");
    expect(task!.stopFirst).toBeUndefined();
  });

  it("survives msh run, and a rerun drops the question", async () => {
    ask(a, "lead");
    handBack(store, a);
    store.append({ type: "reset" });
    await runWorker(store);
    expect(readyLeadNodes(state())).toEqual([]);
    applyEdits(store, [{ op: "rerun", id: "a" }]);
    await runWorker(store);
    expect(readyLeadNodes(state())).toEqual(["a"]);
  });

  it("needs an open question", () => {
    expect(() => handBack(store, a)).toThrow(/no open question/);
    ask(a, "lead");
    expect(() => handBack(store, a, "b")).toThrow(/this claim is for a/);
  });

  it("is what a worker is told to do when its lead sleeps until it ends", () => {
    handBackAll();
    const connector: ClientConnector = { name: "t", description: "", guide: "", envMarkers: [], setupFiles: () => ({}), hint: () => "", dispatch: (t) => ({ prompt: t.prompt }), leadSleeps: true };
    const [task] = claimForClient(store, connector, { ctx: { root } });
    expect(task!.dispatch.prompt).toMatch(/ask the lead: .* --hand-back/);
  });
});

function handBackAll() {
  store.append({ type: "release", ids: ["a", "b"] });
}

it("does not attach a late answer from an old plan to a new question", () => {
  const old = ask(a, "lead").id;
  store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" } } } });
  store.append({ type: "ready", id: "a", key: "k" });
  const [t] = claimForClient(store, "codex");
  expect(ask(t!.claim, "lead").id).not.toBe(old);
  expect(() => answerMessage(store, old, "late")).toThrow(/no question/);
});
