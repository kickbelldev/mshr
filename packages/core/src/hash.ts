import { sha256, sha256File } from "./file-chunks.js";
import { reviewTarget } from "./review-target.js";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { globSync } from "tinyglobby";
import { runnerModelEnv } from "./model.js";
import type { ResolvedRunner } from "./runners.js";
import { resultSpec } from "./result-spec.js";
import { hashEnvInputs } from "./run-env.js";
import { skillRefs, type SkillRef } from "./skills.js";
import type { NodeSpec } from "./types.js";

export { sha256, sha256File } from "./file-chunks.js";

/** [프로젝트 기준 경로, 내용 해시] 목록. */
export type FileHashes = [string, string][];

/** 다른 갈래의 작업이 그 사이 지운 파일일 수 있다. 없어진 것도 하나의 상태로 본다. */
export function hashNow(path: string): string {
  try {
    return sha256File(path);
  } catch {
    return "unreadable";
  }
}

/** inputs glob에 걸리는 파일들의 [경로, 내용 해시] 목록 (정렬됨). */
export function hashInputs(root: string, patterns: string[]): [string, string][] {
  return inputPaths(root, patterns).map((f) => [f, sha256File(join(root, f))]);
}

/** 진단과 캐시가 같은 파일 집합을 본다. */
export function inputPaths(root: string, patterns: string[]): string[] {
  if (patterns.length === 0) return [];
  return globSync(patterns, { cwd: root, ignore: [".mshr/**"], onlyFiles: true }).sort();
}

/** outputs glob에 걸리는 파일 전체의 해시. 걸리는 파일이 없으면 null. */
export function hashOutputs(root: string, patterns: string[]): string | null {
  return outputsHash(hashInputs(root, patterns));
}

/** 산출물 목록([경로, 내용 해시])의 해시. 비었으면 null. */
export function outputsHash(files: [string, string][]): string | null {
  return files.length === 0 ? null : sha256(JSON.stringify(files));
}

/**
 * agent 노드의 출력 해시에 넣을 작업 파일의 상태. 요약 글이 같아도 파일을 다르게 고쳤으면 아래 노드(리뷰 등)가 다시 돈다.
 * outputs를 선언한 노드는 그 파일의 해시가 이 일을 한다. Git으로 확인할 수 없으면 매번 다르다고 본다.
 */
export function workFingerprint(root: string, node: NodeSpec, id: string): string | null {
  if (node.outputs) return null;
  const cwd = resolve(root, node.cwd ?? ".");
  const inside = relative(root, cwd);
  // 프로젝트 밖의 worktree에서 일하는 노드는 그쪽도 본다.
  const outside = inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside);
  const states = (outside ? [root, cwd] : [root]).map((dir) => reviewTarget(dir, id));
  return states.includes(null) ? randomUUID() : sha256(JSON.stringify(states));
}

/** 캐시 키를 이루는 것들. msh why가 지난번과 비교해 무엇이 바뀌었는지 보여 준다. */
export interface KeyMaterial {
  v: 1 | 2;
  id?: string;
  questionId?: string;
  report?: string;
  fingerprint?: NodeSpec["fingerprint"];
  run: string | null;
  runEnv?: "isolated";
  reviewTarget?: string | null;
  agent: string | null;
  approve?: string;
  /** 사용자가 고를 안. */
  options?: NodeSpec["options"];
  cwd: string | null;
  runner: string | null;
  env: [string, string][] | null;
  /** envInputs에 적은 변수와 값의 해시 (없는 변수는 null). */
  envInputs?: [string, string | null][];
  deps: [string, string][];
  /** inputs 없는 run 노드가 다른 run 노드를 거쳐 따르는 승인과 그 답 (approval-scope.ts). 바로 기다리는 승인은 deps에 있다. */
  approvals?: [string, string][];
  /** 승인 노드는 위쪽 노드가 inputs와 outputs에 적은 파일도 함께 담는다 (approval.ts). */
  inputs: [string, string][];
  /** 승인 노드: 위쪽 노드마다 그 파일들의 해시. 어느 노드를 다시 확인할지 정한다. */
  upstreamFiles?: [string, string][];
  outputs?: string[];
  result?: string;
  planner?: true;
  model?: string;
  modelEnv?: Record<string, string>;
  web?: boolean;
  skills?: SkillRef[];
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

interface ReviewScope {
  isolated: boolean;
  outputs?: string[];
}

/** Git에 보이지 않는 산출물도 검토를 맡길 때와 끝낼 때 같은 내용이어야 한다. */
function reviewIdentity(root: string, subject: string, scope?: ReviewScope): string | null {
  if (scope?.isolated) return null;
  const git = reviewTarget(root, subject);
  if (!git || !scope?.outputs) return git;
  try {
    const artifacts = hashOutputs(root, scope.outputs);
    return artifacts && sha256(JSON.stringify([git, artifacts]));
  } catch {
    return null;
  }
}

export function keyMaterial(
  root: string,
  node: NodeSpec,
  depOutputs: Record<string, string>,
  runner: Pick<ResolvedRunner, "command" | "modelEnv"> | string | null = null,
  id?: string,
  review?: ReviewScope,
  graph?: string,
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
    ...(node.run !== undefined ? { runEnv: "isolated" as const } : {}),
    ...(node.reviewOf !== undefined ? { reviewTarget: reviewIdentity(root, node.reviewOf, review) } : {}),
    agent: node.agent ?? null,
    ...(node.approve !== undefined ? { approve: node.approve } : {}),
    ...(node.options !== undefined ? { options: node.options } : {}),
    cwd: node.cwd ?? null,
    runner: command,
    env: node.env ? Object.entries(node.env).sort() : null,
    // 선언이 없으면 키를 예전과 같게 둔다.
    ...(node.envInputs?.length ? { envInputs: hashEnvInputs(node) } : {}),
    deps: Object.entries(depOutputs).sort(),
    inputs: hashInputs(root, node.inputs ?? []),
    ...(result ? { result } : {}),
    ...(node.planner ? { planner: true as const } : {}),
    // 선언한 산출물 위치가 바뀌면 다른 노드다 (선언이 없으면 키를 예전과 같게 둔다).
    ...(node.outputs ? { outputs: node.outputs } : {}),
    // 모델을 바꾸면 다른 노드다 (지정하지 않았으면 키를 예전과 같게 둔다).
    ...(node.model ? { model: node.model } : {}),
    ...(node.model && modelEnv ? { modelEnv } : {}),
    // 웹을 켜고 끄면 다른 노드다. 앱에서 사용자가 고른 것(MSHR_WEB)은 넣지 않는다.
    ...(node.web !== undefined ? { web: node.web } : {}),
    ...(node.skills?.length ? { skills: skillRefs({ root, graph }, node) } : {}),
  };
}
