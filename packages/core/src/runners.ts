import { modelChoice, type ModelChoice } from "./model.js";
import { shellQuote } from "./terminal.js";
import type { GraphSpec, NodeSpec, RunnerSpec } from "./types.js";

export const HOST = "host";
export const DEFAULT_RUNNER_MAX = 3;

/**
 * 내장 러너. 기본값은 보수적이다: claude는 파일 편집만 허용하고 셸 명령은 막는다.
 * 검증(테스트, 빌드)은 run 노드가 맡는 것이 mshr의 전제다. 셸이 필요하면 그래프의 runners에서 덮어쓴다.
 */
export const PRESET_RUNNERS: Record<string, RunnerSpec> = {
  claude: { command: 'claude -p --output-format json --permission-mode acceptEdits < "$MSHR_PROMPT_FILE"' },
  codex: { command: 'codex exec --full-auto "$(cat "$MSHR_PROMPT_FILE")"' },
};

/**
 * agent 노드의 러너 이름. host면 사람이 붙은 쪽(팀 멤버 또는 리드)이 처리한다.
 * 우선순위: 노드 runner > 팀 runner > (팀이 없을 때만) 그래프 기본 runner.
 */
export function runnerName(graph: GraphSpec, node: NodeSpec): string {
  if (node.runner) return node.runner;
  if (node.team) return graph.teams?.[node.team]?.runner ?? HOST;
  return graph.runner ?? HOST;
}

export type Route =
  | { kind: "run" }
  | { kind: "headless"; runner: string }
  | { kind: "team"; team: string; role?: string }
  /** 팀 없이 역할만: 어느 팀이든 그 역할의 멤버. exceptTeam의 멤버는 제외 (리뷰는 다른 팀이). */
  | { kind: "role"; role: string; exceptTeam?: string }
  | { kind: "lead" };

/** 노드를 누가 처리하는가. */
export function routeOf(graph: GraphSpec, node: NodeSpec): Route {
  if (node.agent === undefined) return { kind: "run" };
  const r = runnerName(graph, node);
  if (r !== HOST) return { kind: "headless", runner: r };
  if (node.team) return { kind: "team", team: node.team, ...(node.role ? { role: node.role } : {}) };
  if (node.role) return { kind: "role", role: node.role, ...(node.reviewOf ? { exceptTeam: graph.nodes[node.reviewOf]?.team } : {}) };
  return { kind: "lead" };
}

/** 멤버가 이 노드를 맡을 수 있는가. */
export function canTake(graph: GraphSpec, node: NodeSpec, member: { name?: string; team: string; roles: string[] }): boolean {
  if (member.name && node.askedBy === member.name) return false; // 자기 질문에는 자기가 답하지 않는다
  const route = routeOf(graph, node);
  if (route.kind === "role") return member.roles.includes(route.role) && member.team !== route.exceptTeam;
  return route.kind === "team" && route.team === member.team && (!route.role || member.roles.includes(route.role));
}

/** 내장 러너가 모델 등급을 받는 방법: claude는 --model, codex는 추론 강도(-c model_reasoning_effort)와 -m. */
const PRESET_MODELS: Record<string, (m: ModelChoice) => RunnerSpec> = {
  claude: (m) => ({
    command: `claude -p --output-format json --permission-mode acceptEdits${m.model ? ` --model ${shellQuote(m.model)}` : ""} < "$MSHR_PROMPT_FILE"`,
  }),
  codex: (m) => ({
    command: `codex exec --full-auto${m.model ? ` -m ${shellQuote(m.model)}` : ""}${m.effort ? ` -c model_reasoning_effort=${m.effort}` : ""} "$(cat "$MSHR_PROMPT_FILE")"`,
  }),
};

/** 내장 러너의 모델 등급 해석 (fast/deep → 실제 모델 또는 추론 강도). */
export const PRESET_TIERS: Record<string, Partial<Record<"fast" | "deep", ModelChoice>>> = {
  claude: { fast: { model: "haiku" }, deep: { model: "opus" } },
  codex: { fast: { effort: "low" }, deep: { effort: "high" } },
};

/**
 * 러너 이름을 실행 방법으로. model(노드의 model)은 내장 러너면 명령에 넣는다 (지정이 없으면 명령이 예전과 같다).
 * 그래프에 정의한 러너는 $MSHR_MODEL, $MSHR_EFFORT, $MSHR_MODEL_TIER를 쓰면 된다.
 */
export function resolveRunner(graph: GraphSpec, name: string, model?: string): RunnerSpec | null {
  if (name === HOST) return null;
  const custom = graph.runners?.[name];
  if (typeof custom === "string") return { command: custom };
  if (custom) return custom;
  const preset = PRESET_MODELS[name];
  if (!preset) return PRESET_RUNNERS[name] ?? null;
  return model ? preset(modelChoice(model, PRESET_TIERS[name] ?? {})) : PRESET_RUNNERS[name]!;
}

export interface PromptInput {
  id: string;
  instruction: string;
  upstream: { id: string; status: string; summary: string; result?: unknown; log?: string }[];
  note?: string;
  /** 이 노드가 남길 결과(JSON)의 설명과, 그 JSON을 쓸 파일. */
  result?: { describe: string; path: string };
  /** 역할 노트 (역할 이름 → 내용). */
  roleNotes?: Record<string, string>;
  /** 에이전트가 일하는 디렉터리 (절대 경로). 파일 도구가 절대 경로를 요구하는 러너가 있어 알려 준다. */
  cwd?: string;
  /**
   * 끝내는 방법. reply(기본): 마지막 줄 DONE/FAILED로 답한다 (헤드리스 러너가 출력을 읽는다).
   * msh: 에이전트가 직접 msh done/fail을 부른다 (클라이언트 서브에이전트). 값은 쓸 msh 명령 (예: "msh", "msh -g api").
   */
  finish?: { msh: string };
}

const RESULT_IN_PROMPT = 4000;
const clip = (s: string) => (s.length > RESULT_IN_PROMPT ? `${s.slice(0, RESULT_IN_PROMPT)}\n... (cut; full result: msh show <id> --json)` : s);

export function buildPrompt(input: PromptInput): string {
  const lines = [
    `You are running one step ("${input.id}") of a task graph managed by msh (mshr).`,
    "Do only this step. Other steps may be running at the same time in the same directory,",
    input.finish
      ? "so change only the files this step needs. Do not run msh commands other than the msh done / msh fail call at the end."
      : "so change only the files this step needs. Do not run msh commands.",
    ...(input.cwd
      ? [`Working directory: ${input.cwd}. File paths in the task are relative to it; if a tool needs an absolute path, join them with this directory.`]
      : []),
    "",
    "## Task",
    input.instruction,
  ];
  if (input.upstream.length > 0) {
    lines.push("", "## Results of the steps this depends on");
    for (const u of input.upstream) {
      lines.push("", `### ${u.id} (${u.status})`, u.summary || "(no summary)");
      if (u.log) lines.push("", `Full output (the summary above is cut): ${u.log}`);
      if (u.result !== undefined) lines.push("", "Result (JSON):", "```json", clip(JSON.stringify(u.result, null, 2)), "```");
    }
  }
  if (input.note) lines.push("", "## Feedback on a previous attempt", input.note);
  for (const [role, text] of Object.entries(input.roleNotes ?? {})) {
    if (text) lines.push("", `## Shared notes for the ${role} role (conventions and decisions; follow them)`, text);
  }
  if (input.result) {
    lines.push(
      "",
      "## Result to hand to later steps",
      `Write this as JSON to ${input.result.path} (only JSON, no prose): ${input.result.describe}`,
      "Later steps read it as data, so keep the shape exactly as described.",
    );
  }
  if (input.finish) {
    const msh = input.finish.msh;
    const q = shellQuote(input.id);
    lines.push(
      "",
      "## When you finish",
      "Record the outcome with msh (run it in the working directory above; this is how the task graph learns you are done):",
      "",
      "```sh",
      input.result
        ? `${msh} done ${q} --summary "<at most 5 lines: what you did, what later steps need to know>" --result-file ${shellQuote(input.result.path)}`
        : `${msh} done ${q} --summary "<at most 5 lines: what you did, what later steps need to know>"`,
      `${msh} fail ${q} --reason "<why>"   # only if you could not complete the step; not being able to run tests is not a failure`,
      "```",
      "",
      "If msh done prints an error (for example a declared output file is missing), fix it and run msh done again.",
      "Then reply with the same short summary, ending with DONE or FAILED: <reason> on its own line.",
    );
    return lines.join("\n") + "\n";
  }
  lines.push(
    "",
    "## When you finish",
    "End your reply with a short summary (at most 5 lines) of what you did and what later steps need to know.",
    "Then write one final line, exactly one of:",
    "DONE",
    "FAILED: <reason>   (only if you could not complete the step; not being able to run tests is not a failure)",
  );
  return lines.join("\n") + "\n";
}

const AGENT_SUMMARY_LINES = 8;

export interface AgentResult {
  summary: string;
  failed: boolean;
  /** 실패로 판단한 이유. */
  reason?: string;
  /** 러너가 알려 준 비용(USD). claude --output-format json일 때. */
  costUsd?: number;
}

const strip = (l: string) => l.replace(/[*_`>#]/g, "").trim();
/** 마지막 줄이 FAILED: <이유>면 실패. "FAILED: no" 같은 부정 답은 실패가 아니다. */
const FAILED_LINE = /^FAILED:\s*(?!(no|none|nothing|n\/a)\b)\S/i;

/**
 * 헤드리스 에이전트 출력을 해석한다. claude --output-format json 결과면 result 텍스트와 비용을 꺼낸다.
 * 실패 판정은 마지막 줄의 FAILED: 표시만 본다 (본문 중간의 FAILED는 무시).
 */
export function agentSummary(log: string): AgentResult {
  let text = log;
  let costUsd: number | undefined;
  let isError = false;
  const trimmed = log.trim();
  const jsonStart = trimmed.lastIndexOf("\n{");
  const candidate = trimmed.startsWith("{") ? trimmed : jsonStart >= 0 ? trimmed.slice(jsonStart + 1) : "";
  if (candidate) {
    try {
      const j = JSON.parse(candidate) as { result?: string; total_cost_usd?: number; is_error?: boolean };
      if (typeof j.result === "string") text = j.result;
      if (typeof j.total_cost_usd === "number") costUsd = j.total_cost_usd;
      isError = j.is_error === true;
    } catch {
      // 일반 텍스트 출력
    }
  }
  const lines = text
    .split("\n")
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() !== "");
  const last = strip(lines.at(-1) ?? "");
  const failedLine = FAILED_LINE.test(last);
  const body = /^DONE[.!]?$/.test(last) || /^FAILED:/i.test(last) ? lines.slice(0, -1) : lines;
  const tail = body.slice(-AGENT_SUMMARY_LINES);
  const failed = failedLine || isError;
  const reason = failedLine ? last : isError ? "the agent reported an error" : undefined;
  const summary = [...(reason ? [reason] : []), ...tail].join("\n");
  return { summary, failed, ...(reason ? { reason } : {}), ...(costUsd !== undefined ? { costUsd } : {}) };
}
