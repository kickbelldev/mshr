import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginRun, installPlan, pollWait, Store } from "@mshr/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnWorker } from "./spawn-worker.js";

let store: Store;
let cli: string;
beforeEach(() => {
  store = Store.init(mkdtempSync(join(tmpdir(), "mshr-spawn-")));
  // 워커가 아직 소유권을 얻지 못한 동안을 붙잡아 둔다: 띄운 프로세스가 아무것도 하지 않는다.
  cli = join(store.root, "noop.mjs");
  writeFileSync(cli, "");
});
afterEach(() => rmSync(store.root, { recursive: true, force: true }));

it("keeps msh wait waiting for the new worker after the last one died in the middle of a node", () => {
  installPlan(store, { version: 1, nodes: { a: { run: "true" } } }, "a.yaml");
  beginRun(store);
  store.append({ type: "start", id: "a", key: "k" });
  const poll = () => pollWait(store, store.events().length, Infinity)?.reason;
  // 아무도 이어 가지 않으면 진행되지 않는다.
  expect(poll()).toBe("idle");
  spawnWorker(cli, store, beginRun(store)!.planId);
  expect(poll()).toBeUndefined();
});
