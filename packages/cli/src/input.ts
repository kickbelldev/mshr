import { mshCommand, Store } from "@mshr/core";
import { readFileSync } from "node:fs";
import { sep } from "node:path";

/** 사용 오류(없는 프로젝트·그래프, 잘못된 인자)의 종료 코드. MCP 서버도 이 값으로 "볼 그래프가 없다"를 가린다. */
export const USAGE_EXIT = 2;
export class UsageError extends Error {}

export function missingGraphMessage(root: string | null, name: string | undefined, source?: "-g" | "MSHR_GRAPH"): string {
  if (root === null) return `no .mshr/ found. run \`${mshCommand("plan", name ?? "")} <file>\` first`;
  const names = Store.graphs(root);
  if (name && Store.has(root)) {
    const from = source ? ` (from ${source})` : "";
    return `named graph "${name}"${from} not found in ${root}; ` +
      `this project has ${names.length ? `the default graph and ${names.join(", ")}` : "only the default graph"} (unset MSHR_GRAPH, or msh plan <file> -g <name>)`;
  }
  return `no ${name ? `graph ${name}` : "default graph"} in ${root}${names.length ? `. named graphs: ${names.join(", ")} (use msh -g <name> ...)` : ". run `msh plan <file>` first"}`;
}

/** 이 그래프의 헤드리스 agent 실행 안에서 부른 명령인가. 다른 프로젝트를 다루는 명령(에이전트가 돌린 테스트 등)은 아니다. */
export const inHeadlessRun = (store: Store): boolean => process.env.MSHR_PROMPT_FILE?.startsWith(store.dir + sep) === true;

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
