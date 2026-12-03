import { readFileSync } from "node:fs";

/** 사용 오류(없는 프로젝트·그래프, 잘못된 인자)의 종료 코드. MCP 서버도 이 값으로 "볼 그래프가 없다"를 가린다. */
export const USAGE_EXIT = 2;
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
