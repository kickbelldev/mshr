import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { claimNext, completeAgent } from "./agent.js";
import { runWorker } from "./engine.js";
import { addQuestion } from "./graph-edits.js";
import { buildMapData } from "./map.js";
import { Store } from "./store.js";
import { answerMessage, handBack, sendMessage } from "./talk.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-messages-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const messages = () => buildMapData(store.events())!.messages;

it("puts a question and its answer on the map in the asker's words, without the prompt around them", async () => {
  store.append({ type: "plan", graph: { version: 1, nodes: { build: { agent: "build it" } } } });
  await runWorker(store);
  expect(messages()).toBeUndefined();

  addQuestion(store, "backend", "Which error format?\nJSON or text?");
  await runWorker(store);
  const [open] = messages()!;
  expect(open).toMatchObject({ from: { kind: "lead" }, to: [{ kind: "agent", name: "backend" }], text: "Which error format?\nJSON or text?", waitingOn: { kind: "agent", name: "backend" } });
  expect(open).not.toHaveProperty("waits");

  const task = claimNext(store, { only: "ask-1" })!;
  completeAgent(store, "ask-1", { claim: task.claim!, summary: "JSON" });
  const [answered] = messages()!;
  expect(answered).toMatchObject({ id: open!.id, answer: { by: { kind: "lead" }, text: "JSON" } });
  expect(answered).not.toHaveProperty("waitingOn");
});

it("names the task that waits for the answer only while its agent holds it", () => {
  store.append({ type: "plan", graph: { version: 1, nodes: {
    build: { agent: "build it" },
    q: { agent: "a question written by hand", role: "backend", askedBy: "m1", askWaits: true },
  } } });
  expect(messages()![0]).toMatchObject({ from: { kind: "agent", name: "m1" }, text: "a question written by hand", waitingOn: { name: "backend" } });
  expect(messages()![0]).not.toHaveProperty("waits");
  store.append({ type: "ready", id: "build", key: "k" });
  store.append({ type: "claim", id: "build", token: "secret-token", by: "m1", session: "s", workspace: null });
  expect(messages()![0]).toMatchObject({ from: { node: "build" }, waits: "build" });
  expect(JSON.stringify(messages())).not.toContain("secret-token");
});

it("shows what working agents say to each other, who has to answer now, and which step waits", async () => {
  store.append({ type: "plan", graph: { version: 1, nodes: { api: { agent: "api" }, ui: { agent: "ui" } } } });
  await runWorker(store);
  const [api, ui] = ["api", "ui"].map((only) => claimNext(store, { only, client: "codex" })!.claim!);
  const agent = (node: string) => ({ kind: "agent", node });

  sendMessage(store, "all", "Amounts are integers", { token: api });
  const port = sendMessage(store, "api", "Which port?", { token: ui, question: true });
  expect(messages()).toMatchObject([
    { from: agent("api"), to: [agent("ui")], text: "Amounts are integers" },
    { from: agent("ui"), to: [agent("api")], waitingOn: agent("api"), waits: "ui" },
  ]);
  expect(messages()![0]).not.toHaveProperty("waitingOn");

  // 읽지 않은 질문이 있으면 첫 done은 막힌다. 읽고도 답하지 않은 채 끝내면 질문은 리드에게 넘어간다.
  for (let i = 0; i < 2; i++) completeAgent(store, "api", { claim: api!, summary: "done" });
  expect(messages()![1]).toMatchObject({ to: [agent("api")], waitingOn: { kind: "lead" }, waits: "ui" });
  answerMessage(store, port.id, "8080");
  expect(messages()![1]).toMatchObject({ answer: { by: { kind: "lead" }, text: "8080" } });
  expect(messages()![1]).not.toHaveProperty("waits");

  sendMessage(store, "user", "Ship today?", { token: ui, question: true });
  handBack(store, ui!);
  expect(messages()![2]).toMatchObject({ to: [{ kind: "user" }], waitingOn: { kind: "user" }, waits: "ui" });
  for (const token of [api!, ui!]) expect(JSON.stringify(messages())).not.toContain(token);
});

it("closes a question whose asker finished without the answer", async () => {
  store.append({ type: "plan", graph: { version: 1, nodes: { api: { agent: "api" } } } });
  await runWorker(store);
  const claim = claimNext(store, { only: "api", client: "codex" })!.claim!;
  sendMessage(store, "lead", "Which port?", { token: claim, question: true });
  completeAgent(store, "api", { claim, summary: "used 8080" });
  expect(messages()![0]).toMatchObject({ closed: true });
  expect(messages()![0]).not.toHaveProperty("waitingOn");
});
