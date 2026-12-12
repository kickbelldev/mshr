import { createHash } from "node:crypto";
import { fileChunks } from "./file-chunks.js";
import { join } from "node:path";
import { globSync } from "tinyglobby";
import { runnerModelEnv } from "./model.js";
import type { ResolvedRunner } from "./runners.js";
import { resultSpec } from "./result-spec.js";
import type { NodeSpec } from "./types.js";

export function sha256(data: string | Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

export function sha256File(path: string, prefix?: string | Buffer): string {
  const hash = createHash("sha256");
  if (prefix !== undefined) hash.update(prefix);
  for (const chunk of fileChunks(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** inputs glob에 걸리는 파일들의 [경로, 내용 해시] 목록 (정렬됨). */
export function hashInputs(root: string, patterns: string[]): [string, string][] {
  if (patterns.length === 0) return [];
  const files = globSync(patterns, { cwd: root, ignore: [".mshr/**"], onlyFiles: true }).sort();
  return files.map((f) => [f, sha256File(join(root, f))]);
}

/** outputs glob에 걸리는 파일 전체의 해시. 걸리는 파일이 없으면 null. */
export function hashOutputs(root: string, patterns: string[]): string | null {
  const files = hashInputs(root, patterns);
  return files.length === 0 ? null : sha256(JSON.stringify(files));
}

/** 캐시 키를 이루는 것들. msh why가 지난번과 비교해 무엇이 바뀌었는지 보여 준다. */
export interface KeyMaterial {
  v: 1 | 2;
  id?: string;
  questionId?: string;
  report?: string;
  fingerprint?: NodeSpec["fingerprint"];
  run: string | null;
  agent: string | null;
  cwd: string | null;
  runner: string | null;
  env: [string, string][] | null;
  deps: [string, string][];
  inputs: [string, string][];
  outputs?: string[];
  result?: string;
  planner?: true;
  model?: string;
  modelEnv?: Record<string, string>;
}

/**
 * 캐시 키 = 노드 정의 + 입력 파일 내용 + 상위 노드 출력 해시.
 * CLI/worker callers pass the resolved runner. A command string alone cannot identify an inherited model environment.
 * 상위 노드를 다시 돌려도 출력이 같으면 키가 같으므로 하위는 캐시로 건너뛴다.
 */
export function cacheKey(
  root: string,
  node: NodeSpec,
  depOutputs: Record<string, string>,
  runner: Pick<ResolvedRunner, "command" | "modelEnv"> | string | null = null,
  id?: string,
): string {
  return keyOf(keyMaterial(root, node, depOutputs, runner, id));
}

export function keyOf(material: KeyMaterial): string {
  return sha256(JSON.stringify(material));
}

export function keyMaterial(
  root: string,
  node: NodeSpec,
  depOutputs: Record<string, string>,
  runner: Pick<ResolvedRunner, "command" | "modelEnv"> | string | null = null,
  id?: string,
): KeyMaterial {
  // The public command-only overload predates graph/team runner inheritance.
  const command = typeof runner === "string" ? runner : runner?.command ?? null;
  const modelEnv = typeof runner === "string"
    ? (node.runner && node.model ? runnerModelEnv(node.runner, node.model) : undefined)
    : runner?.modelEnv;
  const result = resultSpec(node);
  return {
    v: 2,
    // 명령의 MSHR_NODE와 에이전트 프롬프트에 노드 id가 들어간다.
    id,
    questionId: node.questionId,
    report: node.report,
    fingerprint: node.fingerprint ?? "log",
    run: node.run ?? null,
    agent: node.agent ?? null,
    cwd: node.cwd ?? null,
    runner: command,
    env: node.env ? Object.entries(node.env).sort() : null,
    deps: Object.entries(depOutputs).sort(),
    inputs: hashInputs(root, node.inputs ?? []),
    ...(result ? { result } : {}),
    ...(node.planner ? { planner: true as const } : {}),
    // 선언한 산출물 위치가 바뀌면 다른 노드다 (선언이 없으면 키를 예전과 같게 둔다).
    ...(node.outputs ? { outputs: node.outputs } : {}),
    // 모델을 바꾸면 다른 노드다 (지정하지 않았으면 키를 예전과 같게 둔다).
    ...(node.model ? { model: node.model } : {}),
    ...(node.model && modelEnv ? { modelEnv } : {}),
  };
}
