/** 연결된 도구를 사용자에게 부르는 이름. 에이전트는 mcp__<서버>__<도구>로 부르고, 서버의 이름은 사용자나 플러그인이 지은 것이다. */
export interface ToolName { service: string; name: string }

export function toolName(tool: string): ToolName {
  const [, server = "", name = ""] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? ["", tool.replace(/^mcp__/, ""), ""];
  // claude.ai 계정의 연결과 플러그인의 서버에는 온 곳이 앞에 붙는다: claude_ai_Gmail, plugin_slack_slack
  const own = server.replace(/^claude_ai_/, "").replace(/^plugin_(?:[^_]+_)?(?=.)/, "").replaceAll("_", " ").trim() || server;
  return { service: own.charAt(0).toUpperCase() + own.slice(1), name };
}
