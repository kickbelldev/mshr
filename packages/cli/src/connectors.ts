import antigravity from "@mshr/antigravity";
import claudeCode from "@mshr/claude-code";
import codex from "@mshr/codex";
import t3code from "@mshr/t3code";
import type { ClientConnector } from "@mshr/core";

/**
 * 클라이언트 커넥터. 이름 → 구현 (정적으로 가져와 번들에도 들어가게 한다).
 * 순서가 detectClient의 우선순위다: T3 Code가 맨 앞이다. T3 스레드의 에이전트는 Claude Code·Codex·Antigravity라서 그 표시도 함께 남기지만,
 * T3 안에서는 노드를 T3의 위임 스레드로 넘긴다.
 */
export const CONNECTORS: Record<string, ClientConnector> = {
  [t3code.name]: t3code,
  [claudeCode.name]: claudeCode,
  [codex.name]: codex,
  [antigravity.name]: antigravity,
};

/** 도움말·오류에 쓰는 클라이언트 이름 목록 (claude-code|codex|...). */
export const CLIENT_NAMES = Object.keys(CONNECTORS).join("|");

/** 클라이언트용 플러그인 폴더 (저장소 루트 기준). plugin/이 기본이고 Claude·Codex가 같이 쓴다. lib/msh.mjs는 여기서 만든다. */
export const MAIN_PLUGIN = "plugin";

/**
 * 플러그인 폴더마다 싣는 서브에이전트 정의 (폴더 → agents/ 기준 파일 이름 → 내용). 정의가 없는 폴더도 빈 값으로 들어간다
 * (번들러가 옛 정의를 지우도록). 같은 폴더에 같은 이름을 두 커넥터가 쓰면 오류.
 */
export function pluginFolders(): Record<string, Record<string, string>> {
  const folders: Record<string, Record<string, string>> = { [MAIN_PLUGIN]: {} };
  for (const c of Object.values(CONNECTORS)) {
    if (!c.plugin) continue;
    const { dir } = c.plugin;
    if (!/^[a-z0-9][a-z0-9-]*$/.test(dir)) throw new Error(`plugin folder must be a plain folder name: ${dir}`);
    const files = (folders[dir] ??= {});
    for (const [name, content] of Object.entries(c.plugin.agents())) {
      if (name.includes("/") || name.includes("\\")) throw new Error(`plugin agent file must be a plain file name: ${name}`);
      if (Object.hasOwn(files, name)) throw new Error(`two connectors ship ${dir}/agents/${name}`);
      files[name] = content;
    }
  }
  return folders;
}

export function connectorFor(name: string): ClientConnector {
  // 상속된 이름(constructor 등)은 커넥터가 아니다. 노드를 claim하기 전에 거른다.
  const c = Object.hasOwn(CONNECTORS, name) ? CONNECTORS[name] : undefined;
  if (!c) throw new Error(`unknown client: ${name} (known: ${Object.keys(CONNECTORS).join(", ")})`);
  return c;
}

/**
 * 지금 어느 클라이언트 안에서 도는지. MSHR_CLIENT가 우선이고, 없으면 커넥터마다 밝힌 환경 변수(envMarkers)로 알아본다.
 * 여럿이 겹치면(한 클라이언트 안에서 다른 클라이언트를 띄운 경우) CONNECTORS 순서로 앞선 쪽.
 */
export function detectClient(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return env.MSHR_CLIENT?.trim() || detectClients(env)[0];
}

export function detectClients(env: NodeJS.ProcessEnv = process.env): string[] {
  return Object.values(CONNECTORS).filter(c => c.envMarkers.some(k => env[k])).map(c => c.name);
}

/** Inside a T3 thread the underlying lead still advertises its native client. */
export function leadClientOf(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return detectClients(env).find(name => name !== t3code.name);
}

/** 클라이언트를 알아보는 데 쓰는 환경 변수 전부 (별도 워커나 멤버에게 넘기지 않는다). */
export const CLIENT_ENV = ["MSHR_CLIENT", ...Object.values(CONNECTORS).flatMap((c) => c.envMarkers)];

export function stripClientEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const child = { ...env };
  for (const key of CLIENT_ENV) delete child[key];
  return child;
}
