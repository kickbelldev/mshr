import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { globSync } from "tinyglobby";
import type { NodeSpec } from "./types.js";

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

/** inputs glob에 걸리는 파일들의 [경로, 내용 해시] 목록 (정렬됨). */
export function hashInputs(root: string, patterns: string[]): [string, string][] {
  if (patterns.length === 0) return [];
  const files = globSync(patterns, { cwd: root, ignore: [".mshr/**"], onlyFiles: true }).sort();
  return files.map((f) => [f, sha256(readFileSync(join(root, f)))]);
}

/**
 * 캐시 키 = 노드 정의 + 입력 파일 내용 + 상위 노드 출력 해시.
 * 상위 노드를 다시 돌려도 출력이 같으면 키가 같으므로 하위는 캐시로 건너뛴다.
 */
export function cacheKey(
  root: string,
  node: NodeSpec,
  depOutputs: Record<string, string>,
  runnerCommand: string | null = null,
): string {
  const material = {
    v: 1,
    run: node.run ?? null,
    agent: node.agent ?? null,
    cwd: node.cwd ?? null,
    runner: runnerCommand,
    env: node.env ? Object.entries(node.env).sort() : null,
    deps: Object.entries(depOutputs).sort(),
    inputs: hashInputs(root, node.inputs ?? []),
  };
  return sha256(JSON.stringify(material));
}
