import { readFileSync } from "node:fs";

export class UsageError extends Error {}

export function readInput(file: string): string {
  return readFileSync(file === "-" ? 0 : file, "utf8");
}

export const list = (v: string | undefined): string[] =>
  (v ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

export function needId(rest: string[]): string {
  const id = rest[0];
  if (!id) throw new UsageError("missing node id");
  return id;
}
