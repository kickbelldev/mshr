import type { GraphSpec, NodeSpec, RunnerSpec } from "./types.js";

export const HOST = "host";
export const DEFAULT_RUNNER_MAX = 3;

/**
 * 내장 러너. 기본값은 보수적이다: claude는 파일 편집만 허용하고 셸 명령은 막는다.
 * 검증(테스트, 빌드)은 run 노드가 맡는 것이 mshr의 전제다. 셸이 필요하면 그래프의 runners에서 덮어쓴다.
 */
export const PRESET_RUNNERS: Record<string, RunnerSpec> = {
  claude: { command: 'claude -p --permission-mode acceptEdits < "$MSHR_PROMPT_FILE"' },
  codex: { command: 'codex exec --full-auto "$(cat "$MSHR_PROMPT_FILE")"' },
};

/** agent 노드의 러너 이름. host면 호스트 에이전트가 처리한다. */
export function runnerName(graph: GraphSpec, node: NodeSpec): string {
  return node.runner ?? graph.runner ?? HOST;
}

export function resolveRunner(graph: GraphSpec, name: string): RunnerSpec | null {
  if (name === HOST) return null;
  const custom = graph.runners?.[name];
  if (typeof custom === "string") return { command: custom };
  return custom ?? PRESET_RUNNERS[name] ?? null;
}

export interface PromptInput {
  id: string;
  instruction: string;
  upstream: { id: string; status: string; summary: string }[];
  note?: string;
}

export function buildPrompt(input: PromptInput): string {
  const lines = [
    `You are running one step ("${input.id}") of a task graph managed by msh (mshr).`,
    "Do only this step. Other steps may be running at the same time in the same directory,",
    "so change only the files this step needs. Do not run msh commands.",
    "",
    "## Task",
    input.instruction,
  ];
  if (input.upstream.length > 0) {
    lines.push("", "## Results of the steps this depends on");
    for (const u of input.upstream) lines.push("", `### ${u.id} (${u.status})`, u.summary || "(no summary)");
  }
  if (input.note) lines.push("", "## Feedback on a previous attempt", input.note);
  lines.push(
    "",
    "## When you finish",
    "End your reply with a short summary (at most 5 lines) of what you did and what later steps need to know.",
    'If you could not complete the step, make the first line of that summary start with "FAILED:".',
  );
  return lines.join("\n") + "\n";
}

const AGENT_SUMMARY_LINES = 8;

/** 헤드리스 에이전트 출력의 마지막 몇 줄을 요약으로. FAILED: 줄이 있으면 실패. */
export function agentSummary(log: string): { summary: string; failed: boolean } {
  const lines = log
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const tail = lines.slice(-AGENT_SUMMARY_LINES);
  const failed = tail.some((l) => /^\W*FAILED:/.test(l));
  return { summary: tail.join("\n"), failed };
}
