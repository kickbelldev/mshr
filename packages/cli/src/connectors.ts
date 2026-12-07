import claudeCode from "@mshr/claude-code";
import codex from "@mshr/codex";
import t3code, { insideT3 } from "@mshr/t3code";
import type { ClientConnector } from "@mshr/core";

/** 클라이언트 커넥터. 이름 → 구현 (정적으로 가져와 번들에도 들어가게 한다). */
export const CONNECTORS: Record<string, ClientConnector> = {
  [claudeCode.name]: claudeCode,
  [codex.name]: codex,
  [t3code.name]: t3code,
};

/** 모든 커넥터가 플러그인에 싣는 서브에이전트 정의 (plugin/agents/ 기준 파일 이름 → 내용). 같은 이름을 두 커넥터가 쓰면 오류. */
export function pluginAgents(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const c of Object.values(CONNECTORS)) {
    for (const [name, content] of Object.entries(c.pluginAgents?.() ?? {})) {
      if (name.includes("/") || name.includes("\\")) throw new Error(`plugin agent file must be a plain file name: ${name}`);
      if (Object.hasOwn(files, name)) throw new Error(`two connectors ship plugin/agents/${name}`);
      files[name] = content;
    }
  }
  return files;
}

export function connectorFor(name: string): ClientConnector {
  // 상속된 이름(constructor 등)은 커넥터가 아니다. 노드를 claim하기 전에 거른다.
  const c = Object.hasOwn(CONNECTORS, name) ? CONNECTORS[name] : undefined;
  if (!c) throw new Error(`unknown client: ${name} (known: ${Object.keys(CONNECTORS).join(", ")})`);
  return c;
}

/**
 * 지금 어느 클라이언트 안에서 도는지. MSHR_CLIENT가 우선이고, 없으면 클라이언트가 셸에 남기는 환경 변수로 짐작한다.
 * Claude Code는 CLAUDECODE=1, Codex는 CODEX_SANDBOX(샌드박스 안) 또는 CODEX_THREAD_ID.
 * T3 Code가 먼저다: T3 스레드의 에이전트도 Claude Code나 Codex라 그 표시를 함께 남기지만, 노드는 T3의 위임 스레드로 넘긴다.
 */
export function detectClient(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.MSHR_CLIENT) return env.MSHR_CLIENT;
  if (insideT3(env)) return "t3code";
  if (env.CLAUDECODE === "1") return "claude-code";
  if (env.CODEX_SANDBOX || env.CODEX_THREAD_ID) return "codex";
  return undefined;
}
