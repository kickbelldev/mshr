/**
 * 에이전트에 연결해 둔 서비스(MCP 서버)와, 로그인이 필요한 것에 로그인하기. 더하고 빼는 일은 에이전트가 한다.
 * 에이전트의 설정 파일은 읽지 않고 에이전트에게 묻는다. 주소와 키도 함께 오지만 이름과 상태만 꺼낸다.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { stateHome } from "@mshr/project";
import type { Env } from "../../lib/env.js";
import type { AgentName } from "./agents.js";

/** added: 켜져 있지만, 이어지는지는 에이전트가 일할 때 안다. login: 로그인해야 쓸 수 있다. off: 사용자가 꺼 두었다. */
export type ServiceState = "connected" | "added" | "login" | "failed" | "off";
/** id: 에이전트가 부르는 이름. 사용자나 플러그인이 지은 것이다. */
export interface Service { id: string; state: ServiceState }
/** 보이는 대로. waiting: 브라우저에서 로그인하기를 기다린다. why: 방금 로그인하지 못한 까닭. */
export interface Seen { id: string; state: ServiceState | "waiting"; why?: string }

/** 서비스를 모두 이어 볼 동안 */
const TELL_MS = 20_000;
const LOOK_MS = 300;
/** 사용자가 브라우저에서 로그인할 동안 */
const LOGIN_MS = 10 * 60_000;

/** 어느 프로젝트에도 속하지 않은 폴더에서 묻는다: 저장소에 든 서버를 사용자 몰래 켜지 않는다. 그래서 폴더 하나에만 더한 것은 나오지 않는다. */
function nowhere(): string {
  const dir = join(stateHome(), "desktop");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Agent SDK의 mcpServerStatus()와 같은 물음이다. 모델을 부르지 않는다. 답하지 않거나 이 물음을 모르는 옛 버전이면 undefined. */
function claudeServices(env: Env): Promise<Service[] | undefined> {
  const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--no-session-persistence", "--settings", JSON.stringify({ disableAllHooks: true })];
  return new Promise((done) => {
    const child = spawn("claude", args, { cwd: nowhere(), env, stdio: ["pipe", "pipe", "ignore"] });
    let found: { name: string; status: string }[] | undefined;
    const end = () => {
      clearTimeout(late);
      child.kill();
      done(found?.map(({ name, status }) => ({ id: name, state: status === "connected" ? "connected" : status === "needs-auth" ? "login" : status === "disabled" ? "off" : "failed" })));
    };
    const late = setTimeout(end, TELL_MS);
    const ask = (request_id: string, subtype: string) => child.stdin.write(`${JSON.stringify({ type: "control_request", request_id, request: { subtype } })}\n`);
    child.on("error", end).on("close", end);
    child.stdin.on("error", () => {});
    createInterface({ input: child.stdout }).on("line", (line) => {
      let told: { type?: string; response?: { request_id?: string; response?: { mcpServers?: { name: string; status: string }[] } } };
      try {
        told = JSON.parse(line) as typeof told;
      } catch {
        return; // 다른 글이 섞일 수 있다.
      }
      if (told.type !== "control_response" || told.response?.request_id !== "services") return;
      found = told.response.response?.mcpServers ?? found;
      // 잇는 중인 것이 있으면 다시 묻는다.
      if (found?.some(({ status }) => status === "pending")) setTimeout(ask, LOOK_MS, "services", "mcp_status");
      else end();
    });
    ask("begin", "initialize");
    ask("services", "mcp_status");
  });
}

/** Codex는 적어 둔 것과 로그인했는지만 안다. 이어 보지는 않는다. */
function codexServices(env: Env): Promise<Service[] | undefined> {
  return new Promise((done) => {
    const child = spawn("codex", ["mcp", "list", "--json"], { cwd: nowhere(), env, stdio: ["ignore", "pipe", "ignore"], timeout: TELL_MS });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.on("error", () => done(undefined)).on("close", () => {
      try {
        const all = JSON.parse(out) as { name: string; enabled?: boolean; auth_status?: string }[];
        done(all.map(({ name, enabled, auth_status }) => ({ id: name, state: enabled === false ? "off" : auth_status === "not_logged_in" ? "login" : auth_status === "unsupported" ? "added" : "connected" })));
      } catch {
        done(undefined);
      }
    });
  });
}

const ASK: Record<AgentName, (env: Env) => Promise<Service[] | undefined>> = { claude: claudeServices, codex: codexServices };

const quoted = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;
/**
 * macOS의 script는 표준 입력이 소켓이면 시작하지 못하는데, Node가 주는 pipe가 소켓이다. 이름 있는 파이프도 macOS에서는 소켓이라 cat으로 잇는다.
 * bash가 script로 바뀌므로 종료 코드와 취소는 그대로다. script가 끝나면 Node가 소켓을 닫고 cat도 끝난다.
 */
const ON_A_PIPE = 'exec "$@" < <(exec cat 2>/dev/null)';
/** 브라우저를 여는 것과 돌아온 답을 받는 것은 에이전트가 한다. claude는 터미널에서 부를 때만 그렇게 하므로 script로 터미널을 준다. */
export function loginCommand(agent: AgentName, id: string, platform = process.platform): [program: string, args: string[]] {
  const login = [agent, "mcp", "login", "--", id];
  if (agent !== "claude") return [agent, login.slice(1)];
  if (platform === "linux") return ["script", ["-qec", login.map(quoted).join(" "), "/dev/null"]];
  return ["/bin/bash", ["-c", ON_A_PIPE, "bash", "script", "-q", "/dev/null", ...login]];
}

/** 백본에 하나뿐이고 창들이 함께 본다. 창을 닫아도 하던 로그인은 이어진다. */
export class Services {
  private known = new Map<AgentName, { list?: Service[]; asking?: Promise<void> }>();
  private logins = new Map<string, { agent: AgentName; id: string; child: ChildProcess }>();
  private whys = new Map<string, string>();
  /** 바뀔 때마다 부른다. */
  readonly watchers = new Set<() => void>();

  constructor(private env: Promise<Env>) {}

  /** list가 없으면 아직 묻고 있거나(asking) 알 수 없는 것이다. */
  seen(agent: AgentName): { asking: boolean; list?: Seen[] } {
    const { list, asking } = this.known.get(agent) ?? {};
    return {
      asking: !!asking,
      ...(list ? { list: list.map(({ id, state }) => {
        const key = `${agent}/${id}`, why = this.whys.get(key);
        return this.logins.has(key) ? { id, state: "waiting" } : { id, state, ...(why && state === "login" ? { why } : {}) };
      }) } : {}),
    };
  }

  /** 다시 묻는다. 묻는 동안에는 전에 안 것을 보인다. */
  look(agent: AgentName): Promise<void> {
    const now = this.known.get(agent) ?? {};
    if (now.asking) return now.asking;
    const asking = this.env.then(ASK[agent]).then((list) => void this.known.set(agent, list ? { list } : {})).finally(() => this.changed());
    this.known.set(agent, { ...now, asking });
    this.changed();
    return asking;
  }

  async login(agent: AgentName, id: string): Promise<void> {
    const key = `${agent}/${id}`;
    const env = await this.env;
    // 목록에 있는 것만 시작한다.
    if (this.logins.has(key) || !this.known.get(agent)?.list?.some((one) => one.id === id)) return;
    this.whys.delete(key);
    const [program, args] = loginCommand(agent, id);
    // script는 표준 입력이 닫히면 안의 프로그램에도 끝났다고 알린다. 열어 둔다.
    const child = spawn(program, args, { cwd: nowhere(), env: { ...env, TERM: env.TERM ?? "xterm" }, stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.logins.set(key, { agent, id, child });
    this.changed();
    let out = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (out = (out + chunk).slice(-4000)));
    child.stdin.on("error", () => {});
    const late = setTimeout(() => this.cancel(agent, id), LOGIN_MS);
    const code = await new Promise<number | null>((done) => child.once("error", (error) => { out = error.message; done(1); }).once("close", done));
    clearTimeout(late);
    const ours = this.logins.get(key)?.child === child;
    if (ours) this.logins.delete(key);
    if (ours && code !== 0) this.whys.set(key, lastOf(out));
    // 돌던 물음은 로그인하기 전의 것일 수 있다.
    await this.known.get(agent)?.asking;
    await this.look(agent);
  }

  cancel(agent: AgentName, id: string): void {
    const key = `${agent}/${id}`;
    const child = this.logins.get(key)?.child;
    if (!child) return;
    this.logins.delete(key);
    try {
      process.kill(-child.pid!, "SIGTERM");
    } catch {
      // 그새 끝났다.
    }
    this.changed();
  }

  /** 사용자가 브라우저에서 로그인하는 중이다. 창을 닫았어도 백본이 기다려야 로그인이 끝난다. */
  get busy(): boolean {
    return this.logins.size > 0;
  }

  /** 기다리던 로그인을 모두 그만둔다. 백본이 끝나면 그 프로그램만 남는다. */
  stop(): void {
    for (const { agent, id } of [...this.logins.values()]) this.cancel(agent, id);
  }

  private changed(): void {
    for (const tell of this.watchers) tell();
  }
}

/** 에이전트가 마지막으로 한 말. 로그인 주소는 길고 한 번만 쓸 수 있어 보이지 않는다. Claude는 주소를 붙여 넣으라고 물은 줄에 이어서 말한다. */
const lastOf = (out: string) => stripVTControlCharacters(out).split(/[\r\n]+/).map((line) => line.replace(/^.*paste the redirect URL here:/i, "").trim()).filter((line) => line && !/https?:\/\/\S+\?/.test(line)).at(-1)?.slice(0, 200) ?? "";
