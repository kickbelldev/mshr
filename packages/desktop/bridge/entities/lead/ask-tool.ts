/**
 * 에이전트가 연결된 도구를 쓰려 할 때마다 부르는 훅 (entities/agent/tool-hook.ts). 앱에 물음을 띄우고 답을 기다렸다가 에이전트에게 전한다.
 *
 *   node bridge.mjs --ask-tool
 *   표준 입력과 출력: Claude Code와 Codex가 함께 쓰는 PermissionRequest 훅의 규격.
 *   말없이 끝나면 에이전트는 훅이 없을 때처럼 한다: 물을 곳이 없으므로 쓰지 않는다.
 */
import { text } from "node:stream/consumers";
import { askToUse } from "@mshr/project";

/** 거절한 것을 다른 길로 하지 않게 한다. 에이전트만 읽는다. */
const refusal = (note: string) => `The user said no to this tool call in the mshr app${note.trim() ? `, and wrote: ${note.trim()}` : "."}\nDo not try it again or do the same thing another way. Go on without it, or ask the user through msh if the work depends on it.`;

/**
 * 사용자가 에이전트에 깔아 둔 mshr 플러그인의 도구. 스킬은 지도를 띄우라고 하지만 앱이 이미 지도이고, 답을 기다리면 리드가 거기서 멈춘다.
 * 플러그인의 msh는 앱의 것과 판이 다를 수도 있다. 그래서 사용자에게 묻지 않고 바로 돌려보낸다.
 */
const OWN = /^mcp__(?:plugin_[^_]+_)?mshr__/;
const NOT_HERE = "The mshr desktop app already shows the user the run map, so this tool is not needed here. Do not call it again. Run msh in the shell, and go on with the work.";

export async function askTool(): Promise<void> {
  const { tool_name, tool_input, agent_id } = JSON.parse(await text(process.stdin)) as { tool_name?: string; tool_input?: Record<string, unknown>; agent_id?: string };
  const { MSHR_WORK: work, MSHR_NODE: node } = process.env;
  if (!work || !tool_name) return;
  const decide = (decision: object) => void process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }) + "\n");
  if (OWN.test(tool_name)) return decide({ behavior: "deny", message: NOT_HERE });
  // 에이전트가 끝났으면 들을 쪽이 없다.
  const parent = process.ppid;
  const answer = await askToUse(work, { tool: tool_name, input: tool_input ?? {}, ...(agent_id ? { agent: agent_id } : {}), ...(node ? { node } : {}) }, () => process.ppid === parent);
  if (!answer) return;
  decide(answer.allow ? { behavior: "allow" } : { behavior: "deny", message: refusal(answer.note) });
}
