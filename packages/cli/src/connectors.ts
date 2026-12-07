import claudeCode from "@mshr/claude-code";
import codex from "@mshr/codex";
import type { ClientConnector } from "@mshr/core";

/** 클라이언트 커넥터. 이름 → 구현 (정적으로 가져와 번들에도 들어가게 한다). */
export const CONNECTORS: Record<string, ClientConnector> = {
  [claudeCode.name]: claudeCode,
  [codex.name]: codex,
};

/** 모든 커넥터가 플러그인 폴더에 싣는 파일 (플러그인 루트 기준 경로 → 내용). 두 커넥터가 같은 경로를 쓰면 오류. */
export function pluginFiles(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const c of Object.values(CONNECTORS)) {
    for (const [rel, content] of Object.entries(c.pluginFiles?.() ?? {})) {
      if (Object.hasOwn(files, rel)) throw new Error(`two connectors ship plugin/${rel}`);
      files[rel] = content;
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
 */
export function detectClient(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.MSHR_CLIENT) return env.MSHR_CLIENT;
  if (env.CLAUDECODE === "1") return "claude-code";
  if (env.CODEX_SANDBOX || env.CODEX_THREAD_ID) return "codex";
  return undefined;
}
