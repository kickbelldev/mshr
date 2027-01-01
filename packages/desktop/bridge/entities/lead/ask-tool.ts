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

export async function askTool(): Promise<void> {
  const { tool_name, tool_input, agent_id } = JSON.parse(await text(process.stdin)) as { tool_name?: string; tool_input?: Record<string, unknown>; agent_id?: string };
  const { MSHR_WORK: work, MSHR_NODE: node } = process.env;
  if (!work || !tool_name) return;
  // 에이전트가 끝났으면 들을 쪽이 없다.
  const parent = process.ppid;
  const answer = await askToUse(work, { tool: tool_name, input: tool_input ?? {}, ...(agent_id ? { agent: agent_id } : {}), ...(node ? { node } : {}) }, () => process.ppid === parent);
  if (!answer) return;
  const decision = answer.allow ? { behavior: "allow" } : { behavior: "deny", message: refusal(answer.note) };
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } }) + "\n");
}
