import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "@mshr/core";

const cursorPath = (store: Store) => join(store.dir, "wait.cursor");

export function readCursor(store: Store): number {
  try {
    return Number(readFileSync(cursorPath(store), "utf8")) || 0;
  } catch {
    return 0;
  }
}

export function writeCursor(store: Store, n: number): void {
  writeFileSync(cursorPath(store), String(n));
}
