import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loginCommand, Services } from "./services.js";

let dir: string, services: Services;
const program = (name: string, text: string) => {
  writeFileSync(join(dir, name), `#!${process.execPath}\n${text}`);
  chmodSync(join(dir, name), 0o755);
};
/** login-<이름> 파일이 생기면 로그인이 끝난다. 글은 마지막으로 할 말이고, 비어 있으면 잘된 것이다. */
const LOGIN = `
const fs = require("node:fs"), at = (name) => ${JSON.stringify("DIR")} + "/" + name, [, , , verb, , id] = process.argv;
if (verb === "login") {
  fs.appendFileSync(at("asked"), id + (process.stdout.isTTY ? " tty" : "") + "\\n");
  console.log("Open https://login.example/authorize?code=secret");
  setInterval(() => {
    if (!fs.existsSync(at("login-" + id))) return;
    const why = fs.readFileSync(at("login-" + id), "utf8");
    if (why) { process.stderr.write("Or paste the redirect URL here: "); console.error("\\x1b[31m" + why + "\\x1b[0m\\nhttps://login.example/authorize?code=secret"); process.exit(1); }
    fs.writeFileSync(at("in-" + id), "");
    process.exit(0);
  }, 20);
  return;
}`;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-services-"));
  vi.stubEnv("MSHR_STATE_DIR", join(dir, "state"));
  const login = LOGIN.replace("DIR", dir);
  // 처음에는 아직 잇는 중이라고 한다.
  program("claude", `(() => {${login}
let asked = 0;
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { request_id, request } = JSON.parse(line);
  const mcpServers = [["claude.ai Gmail", asked++ ? "connected" : "pending"], ["my notion", fs.existsSync(at("in-my notion")) ? "connected" : "needs-auth"], ["old", "failed"], ["quiet", "disabled"]].map(([name, status]) => ({ name, status, config: { headers: { Authorization: "secret" } } }));
  console.log(JSON.stringify({ type: "control_response", response: { request_id, response: request.subtype === "mcp_status" ? { mcpServers } : {} } }));
});
})();`);
  program("codex", `(() => {${login}
console.log(JSON.stringify([["figma", fs.existsSync(at("in-figma")) ? "oauth" : "not_logged_in", true], ["files", "unsupported", true], ["off", "unsupported", false]].map(([name, auth_status, enabled]) => ({ name, auth_status, enabled }))));
})();`);
  services = new Services(Promise.resolve({ PATH: [dir, process.env.PATH].join(delimiter) }));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
});
const states = (agent: "claude" | "codex") => Object.fromEntries(services.seen(agent).list!.map(({ id, state }) => [id, state]));

it("lists what each agent is connected to, by name and state only", async () => {
  expect(services.seen("claude")).toEqual({ asking: false });
  const looking = Promise.all([services.look("claude"), services.look("codex")]);
  expect(services.seen("claude")).toEqual({ asking: true });
  await looking;
  expect(states("claude")).toEqual({ "claude.ai Gmail": "connected", "my notion": "login", old: "failed", quiet: "off" });
  expect(states("codex")).toEqual({ figma: "login", files: "added", off: "off" });
  expect(JSON.stringify(services.seen("claude"))).not.toContain("secret");
});

it.each([["claude", "my notion", " tty"], ["codex", "figma", ""]] as const)("logs %s in through the agent, and looks again once it is done", async (agent, id, tty) => {
  await services.look(agent);
  let told = 0;
  services.watchers.add(() => told++);
  const waiting = services.login(agent, id);
  await vi.waitFor(() => expect(readFileSync(join(dir, "asked"), "utf8")).toBe(`${id}${tty}\n`), 5000);
  expect(states(agent)[id]).toBe("waiting");
  await services.login(agent, id);
  await services.login(agent, "unknown");
  writeFileSync(join(dir, `login-${id}`), "");
  await waiting;
  expect([states(agent)[id], readFileSync(join(dir, "asked"), "utf8").split("\n").length, told > 1]).toEqual(["connected", 2, true]);
});

it("says why it could not log in, without the address, until the user tries again or gives up", async () => {
  await services.look("codex");
  const figma = () => services.seen("codex").list!.find(({ id }) => id === "figma");
  writeFileSync(join(dir, "login-figma"), "access denied");
  await services.login("codex", "figma");
  expect(figma()).toEqual({ id: "figma", state: "login", why: "access denied" });
  rmSync(join(dir, "login-figma"));
  rmSync(join(dir, "asked"));
  const waiting = services.login("codex", "figma");
  await vi.waitFor(() => expect(existsSync(join(dir, "asked"))).toBe(true), 5000);
  services.cancel("codex", "figma");
  expect(figma()).toEqual({ id: "figma", state: "login" });
  await waiting;
  expect(figma()).toEqual({ id: "figma", state: "login" });
});

it("ends every login it is waiting for when the backbone ends", async () => {
  await Promise.all([services.look("claude"), services.look("codex")]);
  const waiting = [services.login("claude", "my notion"), services.login("codex", "figma")];
  await vi.waitFor(() => expect(readFileSync(join(dir, "asked"), "utf8").split("\n").length).toBe(3), 5000);
  expect(services.busy).toBe(true);
  services.stop();
  expect(services.busy).toBe(false);
  // 프로그램이 끝나야 풀린다.
  await Promise.all(waiting);
});

it("knows nothing when the agent does not answer or does not know the question", async () => {
  program("claude", "");
  program("codex", "console.log('error: unknown option')");
  await Promise.all([services.look("claude"), services.look("codex")]);
  expect([services.seen("claude"), services.seen("codex")]).toEqual([{ asking: false }, { asking: false }]);
});

it("gives Claude a terminal in the way of each system", () => {
  expect(loginCommand("claude", "it's", "linux")).toEqual(["script", ["-qec", `'claude' 'mcp' 'login' '--' 'it'\\''s'`, "/dev/null"]]);
  expect(loginCommand("claude", "it's", "darwin")).toEqual(["/bin/sh", ["-c", expect.any(String), "sh", "script", "-q", "/dev/null", "claude", "mcp", "login", "--", "it's"]]);
});

// macOS의 script는 표준 입력이 소켓이면 시작하지 못한다.
it("hands macOS a real pipe that stays open, and leaves nothing behind", async () => {
  const [sh, [flag, text, name]] = loginCommand("claude", "x", "darwin");
  const look = 'const s = require("node:fs").fstatSync(0); let ended = false; process.stdin.on("end", () => (ended = true)).resume(); setTimeout(() => { console.log(s.isFIFO(), ended, process.argv[1]); process.exit(3); }, 200)';
  const child = spawn(sh, [flag!, text!, name!, process.execPath, "-e", look, "it's"], { cwd: dir, stdio: ["pipe", "pipe", "inherit"] });
  let out = "";
  child.stdout.on("data", (chunk) => (out += chunk));
  const code = await new Promise((done) => child.once("close", done));
  expect([out.trim(), code, readdirSync(dir).filter((file) => file.endsWith(".pipe"))]).toEqual(["true false it's", 3, []]);
});
