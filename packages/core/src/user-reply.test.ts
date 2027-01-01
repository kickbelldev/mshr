import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pendingApprovals } from "./approval.js";
import { claimForClient } from "./client.js";
import { readCursor } from "./cursor.js";
import { runWorker } from "./engine.js";
import { buildMapData } from "./map.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import { answerMessage, leadMessages, readInbox, sendMessage } from "./talk.js";
import { replyAsUser } from "./user-reply.js";
import { pollWait } from "./wait.js";

let root: string;
let store: Store;
const state = () => deriveState(store.events());
const plan = () => state().planId!;
const wait = () => pollWait(store, readCursor(store), 0)!;
const map = () => buildMapData(store.events())!;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-user-reply-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("answering a worker's question on the map", () => {
  let a: string;
  beforeEach(async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "A" } } } });
    await runWorker(store);
    a = claimForClient(store, "codex")[0]!.claim;
    wait();
  });
  const ask = (to: string) => sendMessage(store, to, "v1 or v2?", { token: a, question: true, context: " tests are red ", options: ["v1", "v2"], recommended: 1 }).id;

  it("reaches the worker as the user's answer and tells the lead once", () => {
    const id = ask("user");
    expect(wait().messages).toMatchObject([{ id, context: "tests are red", options: ["v1", "v2"], recommended: 1 }]);
    expect(map().messages).toMatchObject([{ waitingOn: { kind: "user" }, context: "tests are red", options: ["v1", "v2"], recommended: 1 }]);
    replyAsUser(store, plan(), { kind: "answer", message: id, text: "v2" });
    expect(map().messages![0]!.answer).toMatchObject({ by: { kind: "user" }, text: "v2" });
    expect(readInbox(store, a).items).toMatchObject([{ from: "user", text: "v2" }]);
    expect(wait()).toMatchObject({ reason: "reply", replies: [{ kind: "answer", node: "a", message: id, question: "v1 or v2?", text: "v2" }] });
    expect(wait()).toMatchObject({ reason: "timeout", replies: [] });
  });

  it("keeps an answer the lead passed on apart, and does not report it back to the lead", () => {
    answerMessage(store, ask("user"), "v1");
    expect(map().messages![0]!.answer!.by).toEqual({ kind: "lead" });
    expect(wait().reason).toBe("timeout");
  });

  it("refuses a second answer, another plan and a question that was not for the user", () => {
    const id = ask("user");
    expect(() => replyAsUser(store, "other", { kind: "answer", message: id, text: "x" })).toThrow(/plan was replaced/);
    replyAsUser(store, plan(), { kind: "answer", message: id, text: "v2" });
    expect(() => replyAsUser(store, plan(), { kind: "answer", message: id, text: "x" })).toThrow(/already answered/);
    const lead = ask("lead");
    expect(() => replyAsUser(store, plan(), { kind: "answer", message: lead, text: "x" })).toThrow(/not asked to the user/);
    expect(leadMessages(state())).toMatchObject([{ id: lead }]);
  });

  it("takes options only with a question and a recommendation only among them", () => {
    expect(() => sendMessage(store, "lead", "fyi", { token: a, options: ["x"] })).toThrow(/go with a question/);
    expect(() => sendMessage(store, "user", "?", { token: a, question: true, options: ["x"], recommended: 1 })).toThrow(/one of the options/);
    expect(() => sendMessage(store, "user", "?", { token: a, question: true, options: [" "] })).toThrow(/each option/);
  });
});

describe("approving on the map", () => {
  const start = async (fixes = false) => {
    store.append({ type: "plan", graph: { version: 1, nodes: { build: { run: "echo built" }, ok: { approve: "Ship?", needs: ["build"], ...(fixes ? { fixes: "build" } : {}) }, ship: { run: "echo shipped", needs: ["ok"] } } } });
    await runWorker(store);
    wait();
    return pendingApprovals(state())[0]!.ask;
  };

  it("records who answered and lets the next step run", async () => {
    const ask = await start();
    expect(map().nodes.find((n) => n.id === "ok")).toMatchObject({ phase: "user", ask });
    replyAsUser(store, plan(), { kind: "approve", node: "ok", ask, text: "" });
    const ok = map().nodes.find((n) => n.id === "ok")!;
    expect(ok).toMatchObject({ status: "succeeded", answeredBy: "user", summary: "Approved." });
    expect(ok.ask).toBeUndefined();
    expect(wait()).toMatchObject({ reason: "reply", replies: [{ kind: "approve", node: "ok", question: "Ship?" }] });
    await runWorker(store);
    expect(state().nodes.get("ship")!.status).toBe("succeeded");
    expect(() => replyAsUser(store, plan(), { kind: "approve", node: "ok", ask, text: "" })).toThrow(/no longer open/);
  });

  it("records the choice and tells the lead which one it was", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { ok: { approve: "Which?", options: { a: "Plan A", b: "Plan B" }, recommend: "b" } } } });
    await runWorker(store);
    wait();
    const { ask } = pendingApprovals(state())[0]!;
    expect(map().nodes[0]).toMatchObject({ ask, options: [{ value: "a", text: "Plan A" }, { value: "b", text: "Plan B" }], recommend: "b" });
    expect(() => replyAsUser(store, plan(), { kind: "approve", node: "ok", ask, text: "" })).toThrow(/needs a choice/);
    replyAsUser(store, plan(), { kind: "approve", node: "ok", ask, text: "", choice: "a" });
    expect(map().nodes[0]).toMatchObject({ status: "succeeded", result: "a", summary: "Plan A" });
    expect(map().nodes[0]!.options).toBeUndefined();
    expect(wait().replies).toEqual([{ kind: "approve", node: "ok", question: "Which?", text: "Plan A", choice: "a" }]);
  });

  it("needs a reason to reject, and sends it back with the reason", async () => {
    const ask = await start(true);
    expect(() => replyAsUser(store, plan(), { kind: "reject", node: "ok", ask, text: " " })).toThrow(/say why/);
    replyAsUser(store, plan(), { kind: "reject", node: "ok", ask, text: "too early" });
    expect(state().nodes.get("build")!.status).toBe("pending");
    expect(wait().replies).toMatchObject([{ kind: "reject", node: "ok", text: "too early" }]);
  });
});
