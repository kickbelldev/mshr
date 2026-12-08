import { appendFileSync, mkdtempSync, renameSync, rmSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendEvent, EventReader, readEvents } from "./journal.js";

let dir: string;
let path: string;
let reader: EventReader;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-journal-"));
  path = join(dir, "events.jsonl");
  reader = new EventReader(path);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

it("only parses new records and returns a fresh array even without an append", () => {
  appendEvent(path, { type: "reset" });
  const first = reader.read();
  const parse = vi.spyOn(JSON, "parse");
  const again = reader.read();
  again.pop();
  const unchangedCalls = parse.mock.calls.length;
  appendEvent(path, { type: "reset" });
  const next = reader.read();
  const appendedCalls = parse.mock.calls.length;
  parse.mockRestore();
  expect(unchangedCalls).toBe(0);
  expect(appendedCalls).toBe(1);
  expect(next).toEqual(readEvents(path));
  expect(first).toHaveLength(1);
});

it("retries split UTF-8 and returns a complete final line provisionally", () => {
  appendEvent(path, { type: "reset" });
  const line = Buffer.from(JSON.stringify({ type: "ready", id: "한글", key: "", ts: "t" }));
  const cut = line.indexOf("한") + 1;
  appendFileSync(path, line.subarray(0, cut));
  expect(reader.read()).toHaveLength(1);
  appendFileSync(path, line.subarray(cut));
  for (let i = 0; i < 2; i++) expect(reader.read()).toEqual(readEvents(path));
  appendEvent(path, { type: "reset" }); // supplies the missing newline
  expect(reader.read()).toEqual(readEvents(path));
  expect(reader.read()).toHaveLength(3);
});

it("skips interrupted and empty records when the next append starts a new line", () => {
  writeFileSync(path, '\n{"type":"');
  expect(reader.read()).toEqual([]);
  appendEvent(path, { type: "reset" });
  expect(reader.read()).toEqual(readEvents(path));
  expect(reader.read()).toHaveLength(1);
});

it("resets after truncation and a same-size rewrite with new timestamps", () => {
  const line = (id: string) => JSON.stringify({ type: "ready", id, key: "", ts: "t" }) + "\n";
  writeFileSync(path, line("a") + line("b"));
  expect(reader.read()).toHaveLength(2);
  truncateSync(path, Buffer.byteLength(line("a")));
  expect(reader.read()).toEqual(readEvents(path));
  writeFileSync(path, line("c"));
  utimesSync(path, 1, 1);
  expect(reader.read()).toMatchObject([{ id: "c" }]);
  truncateSync(path, 0);
  expect(reader.read()).toEqual([]);
});

it("resets when an in-place overwrite keeps the same inode and grows larger", () => {
  const rec = (event: Record<string, unknown>) => JSON.stringify({ ...event, ts: "t" }) + "\n";
  writeFileSync(path, rec({ type: "ready", id: "old", key: "k1" }));
  expect(reader.read()).toMatchObject([{ id: "old" }]);

  // Same inode (writeFileSync in place) with larger content and a different first line.
  writeFileSync(path, rec({ type: "ready", id: "fresh1", key: "k1" }) + rec({ type: "start", id: "fresh2", key: "k2" }));
  expect(reader.read()).toMatchObject([
    { type: "ready", id: "fresh1" },
    { type: "start", id: "fresh2" },
  ]);

  // Same inode with identical 64+ byte first line prefix but overwritten tail before previous offset.
  const longKey = "a".repeat(80);
  const first = rec({ type: "ready", id: "shared-prefix", key: longKey, rev: 1 });
  const second = rec({ type: "start", id: "shared-prefix", key: "z".repeat(80), rev: 2 });
  writeFileSync(path, first);
  expect(reader.read()).toMatchObject([{ id: "shared-prefix", rev: 1 }]);
  writeFileSync(path, first.replace('"rev":1', '"rev":9') + second);
  expect(reader.read()).toMatchObject([
    { id: "shared-prefix", rev: 9 },
    { type: "start", id: "shared-prefix", rev: 2 },
  ]);
});

it("detects replacement and deletion, and can read a recreated journal", () => {
  expect(reader.read()).toEqual([]);
  appendEvent(path, { type: "reset" });
  expect(reader.read()).toHaveLength(1);
  appendEvent(path + ".new", { type: "ready", id: "new", key: "" });
  renameSync(path + ".new", path);
  expect(reader.read()).toMatchObject([{ type: "ready", id: "new" }]);
  rmSync(path);
  expect(reader.read()).toEqual([]);
  appendEvent(path, { type: "reset" });
  expect(reader.read()).toMatchObject([{ type: "reset" }]);
  expect(() => new EventReader(join(path, "child")).read()).toThrow(/ENOTDIR/);
});
