import type { TalkCommands } from "./commands.js";
import { runnerModelEnv } from "./model.js";
import { skillLines, type TaskSkill } from "./skills.js";
import type { GraphSpec, NodeSpec, RunnerSpec } from "./types.js";

export const HOST = "host";
export const DEFAULT_RUNNER_MAX = 3;

const TALK_RULES = ["ask", "tell", "answer", "inbox", "hand-back"].map((c) => `Bash(msh ${c}:*)`).join(",");

/**
 * 내장 러너. 기본값은 보수적이다: claude는 파일 편집만 허용하고 셸 명령은 막는다.
 * 허용하는 셸 명령은 다른 작업과 말하는 msh 명령뿐이다 (그래프를 바꾸는 msh 명령은 셸을 여는 것과 같아 넣지 않는다).
 * codex는 작업 폴더에만 쓸 수 있다. 말을 기록하고 결과를 쓰도록 그래프의 기록이 있는 폴더만 더한다 (노드 cwd나 worktree에서는 작업 폴더 밖이다).
 * 검증(테스트, 빌드)은 run 노드가 맡는 것이 mshr의 전제다. 셸이 필요하면 그래프의 runners에서 덮어쓴다.
 * 노드의 model은 환경 변수로 받는다 (model.ts의 runnerModelEnv: 등급은 러너 이름의 등급표대로).
 * 실제로 띄울 때는 launchOf가 조금 바꾼다.
 */
export const PRESET_RUNNERS: Record<string, RunnerSpec> = {
  claude: { command: `claude -p --output-format json --permission-mode acceptEdits --allowedTools "${TALK_RULES}" \${MSHR_MODEL:+--model "$MSHR_MODEL"} < "$MSHR_PROMPT_FILE"` },
  codex: {
    // 샌드박스가 읽기는 막지 않아 스킬도 그대로 읽는다.
    command:
      `codex exec --sandbox workspace-write --add-dir "$MSHR_ROOT/.mshr" \${MSHR_MODEL:+-m "$MSHR_MODEL"} \${MSHR_REASONING_EFFORT:+-c model_reasoning_effort="$MSHR_REASONING_EFFORT"} - < "$MSHR_PROMPT_FILE"`,
  },
};

/**
 * claude는 작업 폴더 밖을 읽으려면 허락이 필요하다: 노드 cwd나 worktree에서 일해도 건넨 스킬은 읽게 한다. 쓰기는 열지 않는다.
 * 스킬을 받는 노드만 이 명령을 쓴다. 명령은 캐시 키에 들어가므로 나머지 노드는 다시 돌지 않는다.
 */
const CLAUDE_WITH_SKILLS = PRESET_RUNNERS.claude!.command.replace(TALK_RULES, `${TALK_RULES},Read(/$MSHR_SKILLS_DIR/**)`);

/** 데스크톱 앱에서 사용자가 웹을 허락하지 않은 일인가. 앱은 허락하면 MSHR_WEB=1을, 아니면 빈 값을 물려준다. 터미널에서는 없다. */
export const webRefused = () => process.env.MSHR_WEB === "";

/**
 * 러너가 받는 MSHR_WEB: 이 노드가 웹에서 찾아봐도 되면 1, 아니면 빈 값.
 * 노드의 web이 정하고, 적지 않았으면 앱에서 사용자가 고른 대로 한다. 사용자가 허락하지 않은 일은 그래프가 열지 못한다.
 */
export const webEnv = (node: Pick<NodeSpec, "web">) => ({ MSHR_WEB: !webRefused() && (node.web ?? !!process.env.MSHR_WEB) ? "1" : "" });

/** 웹에서 찾아보게 하는 자리 (webEnv의 MSHR_WEB). */
const withWeb = (command: string) => command.replace(/--allowedTools "([^"]*)"/, '--allowedTools "$1${MSHR_WEB:+,WebSearch,WebFetch}"');

/**
 * 연결된 도구(MCP)를 쓰기 전에 사용자에게 묻는 훅. 데스크톱 앱이 리드와 그 아래에서 도는 msh에 환경 변수로 물려주고, 없으면 넣지 않는다.
 * 값은 그 에이전트의 옵션 하나에 그대로 넘길 글이다 (desktop의 entities/agent/tool-hook.ts).
 */
const CLAUDE_HOOKS = '${MSHR_CLAUDE_HOOKS:+--settings "$MSHR_CLAUDE_HOOKS"} ';
const CODEX_HOOKS = '${MSHR_CODEX_HOOKS:+-c "$MSHR_CODEX_HOOKS"} ';

/** 실제로 부를 명령. steps: 결과만이 아니라 한 일을 하나씩 찍는다 (agent-output.ts의 splitSteps가 나눠 적는다). */
export interface Launch { command: string; steps: boolean }

/**
 * 내장 러너를 띄울 명령. 하는 일은 그대로라 캐시 키는 언제나 runner.command로 만든다. 사용자가 정한 명령은 바꾸지 않는다.
 * - claude는 끝날 때 한 번 찍는 결과(json) 대신 하는 일을 그때그때 찍게 한다(stream-json). 마지막 줄은 같은 결과다.
 * - codex는 로그인 셸을 쓰지 않게 한다. 로그인 셸은 PATH의 순서를 바꿔, 지금 도는 msh 대신 사용자가 전에 깐 msh가 잡힌다.
 * - away: 그래프의 기록이 저장소 밖에 있다 (앱에서 맡긴 작업). 그 폴더를 열어 줘야 앞 작업의 결과를 읽고 제 결과를 쓴다.
 *   앱은 Git 저장소가 아닌 폴더에서도 일을 맡긴다. codex는 그런 곳에서 멈추므로, 앱이 리드를 띄울 때처럼 그 확인을 끈다.
 * - 앱에서 맡긴 작업이면 도구를 쓰기 전에 묻는 훅을 단다 (CLAUDE_HOOKS, CODEX_HOOKS).
 * - shared: 다른 일과 함께 쓰는 폴더가 있다 (upper.ts). 그 폴더를 열어 주고, 거기 있는 노트를 다루는 msh context도 허락한다.
 */
export function launchOf({ command }: Pick<ResolvedRunner, "command">, away: boolean, shared = false): Launch {
  if (command === PRESET_RUNNERS.claude!.command || command === CLAUDE_WITH_SKILLS) {
    const dirs = [...(away ? ['"$MSHR_DIR"'] : []), ...(shared ? ['"$MSHR_SHARED_DIR"'] : [])].join(" ");
    const allowed = shared ? command.replace(TALK_RULES, `${TALK_RULES},Bash(msh context:*)`) : command;
    return { command: withWeb(allowed).replace("claude -p --output-format json", `claude${dirs && ` --add-dir ${dirs}`} -p --output-format stream-json --verbose ${CLAUDE_HOOKS}`.trimEnd()), steps: true };
  }
  if (command === PRESET_RUNNERS.codex!.command) {
    const safe = command.replace("codex exec ", `codex exec -c allow_login_shell=false \${MSHR_WEB:+-c web_search=live} ${CODEX_HOOKS}`);
    const opened = shared ? safe.replace("--add-dir ", '--add-dir "$MSHR_SHARED_DIR" --add-dir ') : safe;
    return { command: away ? opened.replace("--sandbox", "--skip-git-repo-check --sandbox").replace("$MSHR_ROOT/.mshr", "$MSHR_DIR") : opened, steps: false };
  }
  return { command, steps: false };
}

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
 * 사람에게 보일 담당자 이름. 지도와 status --json이 모두 이것을 쓴다 (화면마다 따로 판단하지 않게).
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
  let spec = resolveRunner(graph, name);
  if (spec && node.skills?.length && spec === PRESET_RUNNERS.claude) spec = { ...spec, command: CLAUDE_WITH_SKILLS };
  return spec && { ...spec, name, modelEnv: runnerModelEnv(name, node.model) };
}

/** 고쳐진 산출물을 지키라고 에이전트에게 알리는 말. */
export function editedNote(files: string[]): string {
  return `The user or another step edited ${files.join(", ")} after you last finished. Read the current content first and keep those edits: change only what the task or the feedback asks for instead of writing the files from scratch.`;
}

export interface PromptInput {
  id: string;
  /** 사람이 읽는 이름. 첫 메시지로 스레드를 구분하는 클라이언트(Codex)에서도 보이게 첫 줄에 넣는다. */
  title?: string;
  instruction: string;
  upstreamPath?: string;
  upstream: { id: string; status: string; summary: string; result?: unknown; log?: string }[];
  note?: string;
  /** 이 노드가 지난번에 끝낸 뒤 고쳐진 산출물. */
  edited?: string[];
  /** 이 노드가 남길 결과(JSON)의 설명과, 그 JSON을 쓸 파일. */
  result?: { describe: string; path: string };
  /** 이 노드에게 준 스킬 (skills.ts). */
  skills?: TaskSkill[];
  /** 다른 일과 함께 쓰는 폴더를 알리는 말 (upper.ts). */
  shared?: string[];
  /** 역할 노트 (역할 이름 → 내용). */
  roleNotes?: Record<string, string>;
  /** 에이전트가 일하는 디렉터리 (절대 경로). 파일 도구가 절대 경로를 요구하는 러너가 있어 알려 준다. */
  cwd?: string;
  /**
   * 끝낼 때 부를 명령 (commands.ts의 finishCommands). 리드 클라이언트의 서브에이전트처럼 스스로 배정을 끝내는 쪽에만 준다.
   * 없으면 헤드리스 러너: 마지막 줄(DONE / FAILED)로 알린다.
   */
  finish?: { done: string; fail: string; /** 이 작업을 끝낸 뒤 스스로 더 가져가도 되는 작업 수. */ more: number };
  /** 리드와 다른 작업에게 말하는 명령 (commands.ts의 talkCommands). */
  talk?: TalkCommands & { leadSleeps: boolean };
  /** 시작하기 전에 이 작업에 온 말과, 앞선 작업자가 묻고 받은 답. */
  messages?: string[];
}

const RESULT_IN_PROMPT = 4000;

/** 할 일의 첫 줄. 앱은 서브에이전트가 받은 말의 이 줄로 어느 작업인지 안다 (desktop bridge의 taskIn). */
export const stepLine = (id: string, title?: string) => `You are running one step ("${id}"${title && title !== id ? `: ${title}` : ""}) of a task graph managed by msh (mshr).`;

export function buildPrompt(input: PromptInput): string {
  const lines = [
    stepLine(input.id, input.title),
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
  if (input.edited?.length) lines.push("", "## Files edited since this step last finished", editedNote(input.edited));
  if (input.messages?.length) lines.push("", "## Messages about this step", ...input.messages.flatMap((m, i) => (i ? ["", m] : [m])));
  if (input.skills?.length) lines.push("", "## Skills for this step", ...skillLines(input.skills));
  if (input.shared) lines.push("", "## What this project shares", ...input.shared);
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
      "An answer is final for the one who asked. When you cannot answer yet, do not answer with a promise: run the printed command with --later and say what it depends on. The question stays open, and you answer it once you know.",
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
      "of what you did and what later steps need to know, the main result in the first line. Later steps wait until you do, so call it even if the work was trivial.",
      `- done: ${input.finish.done}`,
      `- could not complete it: ${input.finish.fail}   (not being able to run tests is not a failure)`,
      "If msh done shows new messages instead of finishing, act on them and run it again.",
      ...(input.finish.more > 0
        ? [
            `The lead lets you go on after this step, with up to ${input.finish.more} more. --next records this result and then hands you another step that is ready, printed the same way as this one. It can wait up to a minute for one.`,
            "Each step is a task of its own: do it from its own text, and record it with its own commands. Leave --next out when you have little room left to work carefully.",
            "When msh gives you no other step, end your reply with a short summary of each step you did.",
          ]
        : ["Then end your reply with the same short summary, one for each step if you did several."]),
    );
    return lines.join("\n") + "\n";
  }
  lines.push(
    "",
    "## When you finish",
    "End your reply with a short summary (at most 5 lines) of what you did and what later steps need to know. Put the main result in its first line.",
    "Then write one final line, exactly one of:",
    "DONE",
    "FAILED: <reason>   (only if you could not complete the step; not being able to run tests is not a failure)",
  );
  return lines.join("\n") + "\n";
}
