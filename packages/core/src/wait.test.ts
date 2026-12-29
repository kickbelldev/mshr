import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireWorker, beginRun, installPlan, releaseWorker } from "./lifecycle.js";
import { Store } from "./store.js";
import { pollWait } from "./wait.js";

let store: Store;
beforeEach(() => {
  store = Store.init(mkdtempSync(join(tmpdir(), "mshr-wait-")));
});
afterEach(() => rmSync(store.root, { recursive: true, force: true }));

it("reports done, not idle, when the worker finishes the last node and leaves during the check", () => {
  installPlan(store, { version: 1, nodes: { a: { run: "true" } } }, "a.yaml");
  const { planId } = beginRun(store)!;
  const owner = acquireWorker(store, planId)!;
  store.append({ type: "start", id: "a", key: "k" });
  const poll = () => pollWait(store, 0, Infinity);
  expect(poll()).toBeNull();
  // 기록을 읽은 직후, 워커가 있는지 보기 전에 끝난다.
  const read = store.events.bind(store);
  vi.spyOn(store, "events").mockImplementationOnce(() => {
    const events = read();
    store.append({ type: "finish", id: "a", key: "k", status: "succeeded", summary: "ok", outputHash: "h" });
    releaseWorker(store, owner);
    return events;
  });
  expect(poll()).toMatchObject({ reason: "done" });
});
