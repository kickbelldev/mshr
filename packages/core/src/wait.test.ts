import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { claimNext } from "./agent.js";
import { acquireWorker, beginRun, installPlan, releaseWorker } from "./lifecycle.js";
import { resumeGraph } from "./resume.js";
import { stopSessions, updateMember } from "./session.js";
import { Store } from "./store.js";
import { pollWait } from "./wait.js";

let store: Store;
beforeEach(() => {
  store = Store.init(mkdtempSync(join(tmpdir(), "mshr-wait-")));
});
afterEach(() => rmSync(store.root, { recursive: true, force: true }));

/** 앞으로 nth번째 store.events()가 기록을 돌려준 직후, 호출자가 다른 파일을 보기 전에 change가 끼어든다. */
function afterRead(nth: number, change: () => void) {
  const read = store.events.bind(store);
  const spy = vi.spyOn(store, "events");
  for (let i = 1; i < nth; i++) spy.mockImplementationOnce(read);
  spy.mockImplementationOnce(() => {
    const events = read();
    spy.mockRestore();
    change();
    return events;
  });
}

/** a가 도는 중인 그래프와, a를 끝내고 물러나는 워커. */
function lastNodeRunning() {
  installPlan(store, { version: 1, nodes: { a: { run: "true" } } }, "a.yaml");
  const { planId } = beginRun(store)!;
  const owner = acquireWorker(store, planId)!;
  store.append({ type: "start", id: "a", key: "k" });
  return () => {
    store.append({ type: "finish", id: "a", key: "k", status: "succeeded", summary: "ok", outputHash: "h" });
    releaseWorker(store, owner);
  };
}

it("reports done, not idle, when the worker finishes the last node and leaves during the check", () => {
  const finish = lastNodeRunning();
  const poll = () => pollWait(store, 0, Infinity);
  expect(poll()).toBeNull();
  afterRead(1, finish);
  expect(poll()).toMatchObject({ reason: "done" });
});

it("resumes as done, not incomplete, when the worker finishes the last node and leaves during the check", () => {
  const finish = lastNodeRunning();
  expect(resumeGraph(store)).toMatchObject({ outcome: "incomplete", worker: { kind: "live" } });
  afterRead(1, finish);
  expect(resumeGraph(store)).toMatchObject({ outcome: "done", worker: { kind: "free" }, outstanding: [], next: [] });
});

it.each([1, 2])("does not report idle when a member holding work goes down during the check (after read %i)", (nth) => {
  installPlan(store, { version: 1, teams: { t: {} }, nodes: { a: { agent: "build", team: "t" } } }, "a.yaml");
  store.append({ type: "ready", id: "a", key: "k" });
  const { session } = updateMember(store, "m", { team: "t", roles: ["dev"] });
  expect(claimNext(store, { member: { name: "m", session } })?.id).toBe("a");
  const poll = () => pollWait(store, 0, Infinity);
  expect(poll()).toBeNull();
  afterRead(nth, () => stopSessions(store, { names: ["m"] }, () => {}));
  // 내려가기 전의 모습(아직 일하는 중)이거나 내려간 뒤의 모습이어야 한다. 둘을 섞으면 idle이 된다.
  expect(poll() ?? poll()).toMatchObject({ reason: "org", signals: [{ kind: "no-members", team: "t", nodes: ["a"] }] });
});
