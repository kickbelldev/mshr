/**
 * 에이전트가 연결된 도구(MCP)를 쓰려 할 때 사용자에게 먼저 묻게 하는 훅. 에이전트가 스스로 허락할 수 없는 도구일 때만 불린다:
 * 사용자가 자기 설정에서 이미 허락한 것과, Codex가 읽기만 한다고 아는 것은 묻지 않는다.
 * 훅은 앱이 띄울 때만 옵션으로 달고 사용자의 설정 파일은 바꾸지 않는다. 무엇을 묻고 답하는지는 @mshr/project의 tool-use.ts에 있다.
 */
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { createInterface } from "node:readline";
import type { AgentName } from "./agents.js";

/** 에이전트마다, 그 옵션 하나에 그대로 넘길 글 (claude는 --settings, codex는 -c). 달 수 없으면 없다. */
export type ToolHooks = Partial<Record<AgentName, string>>;

/** 연결된 도구의 이름 */
const MATCHER = "mcp__.*";
/** 사용자가 자리를 비웠을 수 있다. 에이전트가 이만큼은 답을 기다린다 (초). */
const PATIENCE = 7 * 24 * 3600;
/** codex가 답하지 않으면 훅 없이 띄운다. */
const TELL_MS = 15_000;

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
/** 훅이 부를 명령. 셸이 남아 기다리면 에이전트가 끝난 것을 알 수 없어 자리를 내주게 한다. */
export const hookCommand = (program: string[]): string => `exec ${program.map(quoted).join(" ")}`;

/** command: 훅이 불릴 때마다 띄울 명령. 물음은 표준 입력으로 받고 답은 표준 출력으로 낸다. */
export async function toolHooks(command: string, env: NodeJS.ProcessEnv): Promise<ToolHooks> {
  const claude = JSON.stringify({ hooks: { PermissionRequest: [{ matcher: MATCHER, hooks: [{ type: "command", command, timeout: PATIENCE }] }] } });
  // JSON의 글은 TOML에서도 같은 글이다.
  const asks = `PermissionRequest=[{matcher=${JSON.stringify(MATCHER)},hooks=[{type="command",command=${JSON.stringify(command)},timeout=${PATIENCE}}]}]`;
  const trusted = await trustIn(`hooks={${asks}}`, command, env).catch(() => undefined);
  return { claude, ...(trusted ? { codex: `hooks={${asks},state={${JSON.stringify(trusted.key)}={trusted_hash=${JSON.stringify(trusted.hash)}}}}` } : {}) };
}

/**
 * Codex는 사용자가 믿는다고 한 훅만 부른다. 훅을 모두 믿게 하는 옵션은 저장소에 든 훅까지 켜므로, 이 훅 하나만 믿는다고 적는다.
 * 적을 이름과 해시는 그 훅을 단 Codex가 알려 준다. 훅을 모르는 옛 Codex면 undefined.
 */
function trustIn(hooks: string, command: string, env: NodeJS.ProcessEnv): Promise<{ key: string; hash: string } | undefined> {
  const cwd = tmpdir();
  return new Promise((done) => {
    const child = spawn("codex", ["-c", hooks, "app-server"], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    const say = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const end = (found?: { key: string; hash: string }) => {
      clearTimeout(late);
      child.kill();
      done(found);
    };
    const late = setTimeout(end, TELL_MS);
    child.on("error", () => end()).on("close", () => end());
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      let told: { id?: number; result?: { data?: { hooks?: { key: string; command?: string; source: string; currentHash: string }[] }[] } };
      try {
        told = JSON.parse(line) as typeof told;
      } catch {
        return; // 다른 글이 섞일 수 있다.
      }
      if (told.id === 1) {
        say({ method: "initialized" });
        say({ id: 2, method: "hooks/list", params: { cwds: [cwd] } });
      }
      if (told.id !== 2) return;
      const ours = told.result?.data?.flatMap(({ hooks = [] }) => hooks).find((hook) => hook.command === command && hook.source === "sessionFlags");
      end(ours && { key: ours.key, hash: ours.currentHash });
    });
    say({ id: 1, method: "initialize", params: { clientInfo: { name: "mshr", title: "mshr", version: "1" } } });
  });
}
