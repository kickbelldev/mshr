import type { TalkCommands } from "./commands.js";
import { limitSummary } from "./summary-limit.js";
import { runnerModelEnv } from "./model.js";
import type { GraphSpec, NodeSpec, RunnerSpec } from "./types.js";

export const HOST = "host";
export const DEFAULT_RUNNER_MAX = 3;

const TALK_RULES = ["ask", "tell", "answer", "inbox", "hand-back"].map((c) => `Bash(msh ${c}:*)`).join(",");

/**
 * 내장 러너. 기본값은 보수적이다: claude는 파일 편집만 허용하고 셸 명령은 막는다.
 * 허용하는 셸 명령은 다른 작업과 말하는 msh 명령뿐이다 (그래프를 바꾸는 msh 명령은 셸을 여는 것과 같아 넣지 않는다).
 * codex는 작업 폴더에만 쓸 수 있다. 말을 기록하고 결과를 쓰도록 프로젝트의 .mshr만 더한다 (노드 cwd나 worktree에서는 작업 폴더 밖이다).
 * 검증(테스트, 빌드)은 run 노드가 맡는 것이 mshr의 전제다. 셸이 필요하면 그래프의 runners에서 덮어쓴다.
 * 노드의 model은 환경 변수로 받는다 (model.ts의 runnerModelEnv: 등급은 러너 이름의 등급표대로).
 */
export const PRESET_RUNNERS: Record<string, RunnerSpec> = {
  claude: { command: 'claude -p --output-format json --permission-mode acceptEdits --allowedTools "' + TALK_RULES + '" ${MSHR_MODEL:+--model "$MSHR_MODEL"} < "$MSHR_PROMPT_FILE"' },
  codex: {
    command:
      'codex exec --sandbox workspace-write --add-dir "$MSHR_ROOT/.mshr" ${MSHR_MODEL:+-m "$MSHR_MODEL"} ${MSHR_REASONING_EFFORT:+-c model_reasoning_effort="$MSHR_REASONING_EFFORT"} - < "$MSHR_PROMPT_FILE"',
  },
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
  | { kind: "lead" }
  /** 승인 노드: 사용자가 답한다 (approval.ts). */
  | { kind: "user" };

/** 노드를 누가 처리하는가. */
export function routeOf(graph: GraphSpec, node: NodeSpec): Route {
  if (node.approve !== undefined) return { kind: "user" };
  if (node.agent === undefined) return { kind: "run" };
  const r = runnerName(graph, node);
  if (r !== HOST) return { kind: "headless", runner: r };
  if (node.team) return { kind: "team", team: node.team, ...(node.role ? { role: node.role } : {}) };
  if (node.role) return { kind: "role", role: node.role, ...(node.reviewOf ? { exceptTeam: graph.nodes[node.reviewOf]?.team } : {}) };
  return { kind: "lead" };
}

/**
 * 사람에게 보일 담당자 이름. 지도와 패널, status --json이 모두 이것을 쓴다 (화면마다 따로 판단하지 않게).
 * lead agent: 리드(msh next로 받는 쪽). team/role: 그 팀·역할의 멤버. 그 밖: 러너 이름(헤드리스).
 */
export function ownerLabel(route: Route): string {
  switch (route.kind) {
    case "run":
      return "msh";
    case "headless":
      return route.runner;
    case "team":
      return `team ${route.team}${route.role ? `/${route.role}` : ""}`;
    case "role":
      return `role ${route.role}`;
    case "lead":
      return "lead agent";
    case "user":
      return "user";
  }
}

/** 멤버가 이 노드를 맡을 수 있는가. */
export function canTake(graph: GraphSpec, node: NodeSpec, member: { name: string; team: string; roles: string[] }): boolean {
  if (node.askedBy === member.name) return false; // 자기 질문에는 자기가 답하지 않는다
  const route = routeOf(graph, node);
  if (route.kind === "role") return member.roles.includes(route.role) && member.team !== route.exceptTeam;
  return route.kind === "team" && route.team === member.team && (!route.role || member.roles.includes(route.role));
}

export function resolveRunner(graph: GraphSpec, name: string): RunnerSpec | null {
  if (name === HOST) return null;
  const custom = graph.runners && Object.hasOwn(graph.runners, name) ? graph.runners[name] : undefined;
  if (typeof custom === "string") return { command: custom };
  return custom ?? (Object.hasOwn(PRESET_RUNNERS, name) ? PRESET_RUNNERS[name]! : null);
}

/** The headless invocation shared by scheduling, execution and cache decisions. */
export interface ResolvedRunner extends RunnerSpec {
  name: string;
  modelEnv: Record<string, string>;
}

export function resolveNodeRunner(graph: GraphSpec, node: NodeSpec): ResolvedRunner | null {
  if (node.agent === undefined) return null;
  const name = runnerName(graph, node);
  const spec = resolveRunner(graph, name);
  return spec && { ...spec, name, modelEnv: runnerModelEnv(name, node.model) };
}

export interface PromptInput {
  id: string;
  /** 사람이 읽는 이름. 첫 메시지로 스레드를 구분하는 클라이언트(Codex)에서도 보이게 첫 줄에 넣는다. */
  title?: string;
  instruction: string;
  upstreamPath?: string;
  upstream: { id: string; status: string; summary: string; result?: unknown; log?: string }[];
  note?: string;
  /** 이 노드가 남길 결과(JSON)의 설명과, 그 JSON을 쓸 파일. */
  result?: { describe: string; path: string };
  /** 역할 노트 (역할 이름 → 내용). */
  roleNotes?: Record<string, string>;
  /** 에이전트가 일하는 디렉터리 (절대 경로). 파일 도구가 절대 경로를 요구하는 러너가 있어 알려 준다. */
  cwd?: string;
  /**
   * 끝낼 때 부를 명령 (commands.ts의 finishCommands). 리드 클라이언트의 서브에이전트처럼 스스로 배정을 끝내는 쪽에만 준다.
   * 없으면 헤드리스 러너: 마지막 줄(DONE / FAILED)로 알린다.
   */
  finish?: { done: string; fail: string };
  /** 리드와 다른 작업에게 말하는 명령 (commands.ts의 talkCommands). */
  talk?: TalkCommands & { leadSleeps: boolean };
  /** 시작하기 전에 이 작업에 온 말과, 앞선 작업자가 묻고 받은 답. */
  messages?: string[];
}

const RESULT_IN_PROMPT = 4000;

export function buildPrompt(input: PromptInput): string {
  const lines = [
    `You are running one step ("${input.id}"${input.title && input.title !== input.id ? `: ${input.title}` : ""}) of a task graph managed by msh (mshr).`,
    "Do only this step. Other steps may be running at the same time in the same directory,",
    input.finish || input.talk
      ? "so change only the files this step needs. Run only the msh commands listed below."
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
      if (u.result !== undefined) {
        const json = JSON.stringify(u.result, null, 2);
        if (input.upstreamPath && json.length > RESULT_IN_PROMPT) {
          lines.push("", `Result preview (full JSON in ${input.upstreamPath}, entry ${u.id}.result):`, json.slice(0, RESULT_IN_PROMPT));
        } else {
          lines.push("", "Result (JSON):", "```json", json, "```");
        }
      }
    }
  }
  if (input.note) lines.push("", "## Feedback on a previous attempt", input.note);
  if (input.messages?.length) lines.push("", "## Messages about this step", ...input.messages.flatMap((m, i) => (i ? ["", m] : [m])));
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
  if (input.talk) {
    lines.push(
      "",
      "## Talking to the lead and to other steps",
      "Do not guess when a decision is missing or two steps disagree: ask. Ask the user only with the command below. Replace ... with your text (or use --file <path>).",
      `- ask the lead: ${input.talk.ask}`,
      `- the user has to decide: ${input.talk.askUser}`,
      "  The user has not seen your work and may answer from this alone. Put one short question in the first text. In --context say in plain words what you were doing, why you cannot decide, and what each choice leads to. Give the choices as --option and number the one you suggest with --recommend; leave both out when there are no clear choices. Write in the user's language. If the reply asks you something back, explain it in --context and ask again.",
      "  The user reads these texts with Markdown formatting (lists, tables, code, links). When the choice is about how something looks, show it: save a screenshot of each choice as its own PNG file, and put ![what it shows](/absolute/path/without-spaces.png) in that --option, or in --context. Keep the files until you have the answer. The shell runs backticks inside double quotes, so put formatted text in single quotes, and start it with a word, not a dash.",
      ...(input.talk.leadSleeps
        ? ["  Both put this step back: the lead can only answer after you stop. End your reply right away, without msh done. The step continues with the answer later. To ask another step, use its id instead of lead and --wait instead of --hand-back."]
        : ["- ask another step that is being worked on now: the same command with its id instead of lead"]),
      `- tell without waiting: ${input.talk.tell}   (or a step id, or all). Do this when you change something other steps rely on.`,
      `- read messages and see which steps are being worked on now: ${input.talk.inbox}`,
      "Check the messages before large edits. If a question to you arrives, answer it before you go on, because the one who asked is waiting.",
    );
    if (!input.finish) {
      lines.push(
        `If you have waited long and cannot go on, put the step back: ${input.talk.handBack}`,
        "Then end your reply with what you finished and what is left. A new attempt gets that text and the answer.",
        "Read the messages once more right before you finish: nothing can reach you after that.",
        "If you are not allowed to run these commands, do without them: decide what you safely can and say so in your summary, or finish with FAILED and the decision you need.",
      );
    }
  }
  if (input.finish) {
    lines.push(
      "",
      "## When you finish",
      "Record the result yourself with exactly one of these commands, replacing ... with a short summary (at most 5 lines)",
      "of what you did and what later steps need to know. Later steps wait until you do, so call it even if the work was trivial.",
      `- done: ${input.finish.done}`,
      `- could not complete it: ${input.finish.fail}   (not being able to run tests is not a failure)`,
      "If msh done shows new messages instead of finishing, act on them and run it again.",
      "Then end your reply with the same short summary.",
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
  const summary = limitSummary([...(reason ? [reason] : []), ...tail].join("\n"));
  return { summary, failed, ...(reason ? { reason } : {}), ...(costUsd !== undefined ? { costUsd } : {}) };
}
