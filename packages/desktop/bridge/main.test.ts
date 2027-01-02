import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CLIENT_ENV } from "../../cli/src/connectors.js";

/** 빌드한 백본을 진짜로 띄우고, 창(src/bridge.rs) 대신 소켓에 붙어 본다. */
const BACKBONE = fileURLToPath(new URL("../dist/bridge.mjs", import.meta.url));
const MSH = fileURLToPath(new URL("../../cli/dist/index.js", import.meta.url));

let home: string, env: NodeJS.ProcessEnv;
const children: ChildProcess[] = [];
const sockets: Socket[] = [];
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-bb-")));
  mkdirSync(join(home, "bin"));
  mkdirSync(join(home, "shop"));
  // go 파일이 생기면 끝나는 가짜 claude
  writeFileSync(join(home, "bin", "claude"), `#!${process.execPath}
if (process.argv.includes("--input-format")) process.exit(0);
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
readFileSync(0);
appendFileSync("began", "x");
setInterval(() => {
  if (!existsSync("go")) return;
  console.log(JSON.stringify({ type: "result", is_error: false, result: "done", session_id: "s" }));
  process.exit(0);
}, 20);
`);
  chmodSync(join(home, "bin", "claude"), 0o755);
  // 앱의 실행 파일 대신, 띄우라고 받은 알림을 적는다.
  writeFileSync(join(home, "bin", "app"), `#!${process.execPath}
const { appendFileSync, readFileSync } = require("node:fs");
appendFileSync(${JSON.stringify(join(home, "notified"))}, JSON.stringify([process.argv[2], JSON.parse(readFileSync(0, "utf8"))]) + "\\n");
`);
  chmodSync(join(home, "bin", "app"), 0o755);
  // 로그인 셸이 PATH를 바꾸지 않게 한다.
  writeFileSync(join(home, "bin", "shell"), `#!/bin/sh\nshift\nexec /bin/sh -c "$1"\n`);
  chmodSync(join(home, "bin", "shell"), 0o755);
  env = { ...process.env, HOME: home, MSHR_STATE_DIR: join(home, "state"), SHELL: join(home, "bin", "shell"), PATH: [join(home, "bin"), process.env.PATH].join(delimiter) };
});
afterEach(async () => {
  writeFileSync(join(home, "shop", "go"), "");
  for (const socket of sockets.splice(0)) socket.destroy();
  await Promise.all(children.splice(0).map((child) => child.exitCode === null && new Promise((done) => (child.once("exit", done), child.kill()))));
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

function run(build = "one") {
  const child = spawn(process.execPath, [BACKBONE, MSH, build, join(home, "bin", "app"), "en"], { env, stdio: ["ignore", "ignore", "inherit"] });
  children.push(child);
  return { child, ended: new Promise<number | null>((done) => child.once("exit", done)) };
}
/** 창 없이 띄운 알림. */
const notified = () => (existsSync(join(home, "notified")) ? readFileSync(join(home, "notified"), "utf8").trim().split("\n").map((line) => JSON.parse(line)) : []);
const place = (name: string) => join(home, "state", "desktop", name);
/** 창 하나. heard: 받은 줄. */
async function open(build = "one") {
  // 소켓 파일이 생긴 직후에는 아직 받지 않을 수 있다. 진짜 창처럼 붙을 때까지 다시 해 본다.
  const socket = await vi.waitFor(() => new Promise<Socket>((done, fail) => {
    const trying = createConnection(place("backbone.sock"));
    trying.once("connect", () => done(trying)).once("error", fail);
  }), 5000);
  sockets.push(socket);
  socket.on("error", () => {});
  const heard: Record<string, any>[] = [];
  createInterface({ input: socket }).on("line", (line) => heard.push(JSON.parse(line))).on("error", () => {});
  const gone = new Promise((done) => socket.once("close", done));
  const say = (message: object) => socket.write(JSON.stringify(message) + "\n");
  say({ hello: { build, language: "en", project: null } });
  return { socket, heard, gone, say, hears: (kind: string) => vi.waitFor(() => { const found = heard.findLast((one) => kind in one); if (!found) throw new Error(`no ${kind}`); return found[kind]; }, 8000) };
}
const schedule = (id: string, when: object) => {
  mkdirSync(join(home, "state", "schedules", id), { recursive: true });
  writeFileSync(join(home, "state", "schedules", id, "schedule.json"), JSON.stringify({ id, folders: [join(home, "shop")], text: "check the orders", files: [], how: { agent: "claude", apart: false, review: false, web: false, skills: [] }, when, on: true, from: Date.parse("2020-01-01"), at: 0 }));
};

it("hands on nothing of the agent or msh member it was opened from", async () => {
  const left = [...CLIENT_ENV, "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION", "MSHR_ROOT", "MSHR_MEMBER", "MSHR_SESSION", "MSHR_PROMPT_FILE"];
  for (const name of [...left, "MSHR_GRAPH"]) env[name] = "outer";
  // 받은 환경을 그대로 적는 가짜 claude
  writeFileSync(join(home, "bin", "claude"), `#!${process.execPath}
const { renameSync, writeFileSync } = require("node:fs");
if (process.argv.includes("--input-format")) process.exit(0);
writeFileSync("half", JSON.stringify(process.env));
renameSync("half", "env.json");
`);
  run();
  const window = await open();
  window.say({ do: "start", project: null, folders: [join(home, "shop")], agent: "claude", model: null, text: "check the orders", files: [], apart: false, review: false, skills: [], web: false, makes: null });
  const file = join(home, "shop", "env.json");
  await vi.waitFor(() => { if (!existsSync(file)) throw new Error("not started yet"); }, 8000);
  const given = JSON.parse(readFileSync(file, "utf8")) as NodeJS.ProcessEnv;
  expect(left.filter((name) => name in given)).toEqual([]);
  expect(given.MSHR_GRAPH).not.toBe("outer");
  expect(given.HOME).toBe(home);
});

it("runs once for every window, each looking at its own work, and keeps others out", async () => {
  const { child } = run();
  const first = await open();
  expect((await first.hears("welcome"))).toBe(true);
  const second = await open();
  for (const window of [first, second]) expect((await window.hears("desk")).groups).toEqual([]);
  expect(statSync(place("backbone.sock")).mode & 0o077).toBe(0);
  // 또 띄운 것은 먼저 도는 것에 자리를 두고 끝난다.
  expect(await run().ended).toBe(0);
  // 한 창이 맡긴 일은 그 창에만 열리고, 목록에는 둘 다 보인다.
  first.say({ do: "start", project: null, folders: [join(home, "shop")], agent: "claude", model: null, text: "check the orders", files: [], apart: false, review: false, skills: [], web: false, makes: null });
  expect(await first.hears("started")).toEqual({ ok: true, note: "" });
  await vi.waitFor(() => expect(second.heard.findLast((one) => one.desk)!.desk.groups.flatMap((group: any) => group.works)).toHaveLength(1), 8000);
  expect(second.heard.some((one) => one.started)).toBe(false);
  expect(child.exitCode).toBeNull();
});

it("lists the work before the login shell and the agents have answered, and asks the agents once for every window", async () => {
  // answer 파일이 생겨야 답하는 셸과, 물을 때마다 적는 claude
  writeFileSync(join(home, "bin", "shell"), `#!/bin/sh\nwhile [ ! -e "${home}/answer" ]; do sleep 0.05; done\nshift\nexec /bin/sh -c "$1"\n`);
  writeFileSync(join(home, "bin", "claude"), `#!/bin/sh\necho x >> "${home}/asked"\necho '{"type":"control_response","response":{"response":{"models":[{"value":"opus","displayName":"Opus"}]}}}'\n`);
  mkdirSync(join(home, "state", "projects", "0a1b2c3d"), { recursive: true });
  writeFileSync(join(home, "state", "projects", "0a1b2c3d", "project.json"), JSON.stringify({ id: "0a1b2c3d", name: "Shop", folders: [join(home, "shop")], at: 1 }));
  run();
  const first = await open();
  expect(await first.hears("desk")).toMatchObject({ known: false, agents: [], openers: [], projects: [{ name: "Shop" }], groups: [{ title: "Shop" }] });
  writeFileSync(join(home, "answer"), "");
  const knows = (window: typeof first) => vi.waitFor(() => expect(window.heard.findLast((one) => one.desk)!.desk).toMatchObject({ known: true, projects: [{ name: "Shop" }], agents: [{ name: "claude", ready: true, models: [{ id: "opus" }] }, { name: "codex" }] }), 8000);
  await knows(first);
  const second = await open();
  await second.hears("desk");
  await knows(second);
  expect(readFileSync(join(home, "asked"), "utf8")).toBe("x\n");
});

it("starts scheduled work with no window open, and ends when nothing is left to do", async () => {
  schedule("0a1b2c3d", { every: "once", day: "2020-01-02", time: "09:00" });
  const { child, ended } = run();
  await vi.waitFor(() => expect(readFileSync(join(home, "shop", "began"), "utf8")).toBe("x"), 10_000);
  // 맡긴 일이 도는 동안에는 남아서 끝나기를 기다린다.
  expect(child.exitCode).toBeNull();
  writeFileSync(join(home, "shop", "go"), "");
  expect(await ended).toBe(0);
  expect([existsSync(place("backbone.sock")), existsSync(place("backbone.json"))]).toEqual([false, false]);
  expect(readFileSync(join(home, "shop", "began"), "utf8")).toBe("x");
  // 볼 창이 없으니 끝난 것을 백본이 알린다. 시작한 것은 알리지 않는다.
  await vi.waitFor(() => expect(notified()).toEqual([["--notify", { show: [{ key: expect.stringContaining(join(home, "shop")), title: "check the orders · Done", body: "done" }], gone: [] }]]), 5000);
}, 30_000);

it("tells once, through the window while there is one", async () => {
  run();
  const window = await open();
  await window.hears("desk");
  const start = (text: string) => window.say({ do: "start", project: null, folders: [join(home, "shop")], agent: "claude", model: null, text, files: [], apart: false, review: false, skills: [], web: false, makes: null });
  start("check the orders");
  await window.hears("started");
  writeFileSync(join(home, "shop", "go"), "");
  expect((await window.hears("news")).show.map(({ title }: { title: string }) => title)).toEqual(["check the orders · Done"]);
  // 창에 알린 것은 창을 닫은 뒤에 또 알리지 않고, 그 뒤에 끝난 것만 알린다.
  rmSync(join(home, "shop", "go"));
  start("write the letter");
  await vi.waitFor(() => expect(window.heard.filter((one) => one.started)).toHaveLength(2), 8000);
  window.socket.destroy();
  await new Promise((done) => setTimeout(done, 500));
  writeFileSync(join(home, "shop", "go"), "");
  await vi.waitFor(() => expect(notified().flatMap(([, { show }]) => show).map(({ title }) => title)).toEqual(["write the letter · Done"]), 10_000);
  expect(window.heard.filter((one) => one.news)).toHaveLength(1);
}, 30_000);

it("tells of a scheduled work it could not start, and which schedule it was", async () => {
  schedule("0a1b2c3f", { every: "once", day: "2026-12-29", time: "09:00" });
  rmSync(join(home, "shop"), { recursive: true });
  expect(await run().ended).toBe(0);
  await vi.waitFor(() => expect(notified()).toEqual([["--notify", { show: [{ key: "schedule/0a1b2c3f", title: "check the orders · Could not start", body: expect.stringContaining(join(home, "shop")) }], gone: [] }]]), 5000);
  mkdirSync(join(home, "shop"));
}, 30_000);

it("stays for the next time after the window closes", async () => {
  const { child } = run();
  const window = await open();
  await window.hears("desk");
  schedule("0a1b2c3e", { every: "hour" });
  window.socket.destroy();
  await vi.waitFor(() => expect(existsSync(join(home, "shop", "began"))).toBe(true), 10_000);
  writeFileSync(join(home, "shop", "go"), "");
  await new Promise((done) => setTimeout(done, 6000));
  expect(child.exitCode).toBeNull();
}, 30_000);

it("makes way for the backbone of another version of the app", async () => {
  const old = run("one");
  const before = await open("one");
  await before.hears("desk");
  const after = await open("two");
  await Promise.all([after.gone, before.gone]);
  expect(after.heard).toEqual([]);
  expect(before.heard.at(-1)).toEqual({ replaced: null });
  expect(await old.ended).toBe(0);
  run("two");
  expect(await (await open("two")).hears("welcome")).toBe(true);
});

it("asks the user before an agent uses a connected tool, and tells the agent the answer", async () => {
  // 도구를 쓰려 할 때의 진짜 claude처럼, 받은 설정의 훅을 부르고 그 답을 적는다. 리드는 계획을 세우기 전에 한 번 묻고, msh가 띄운 에이전트가 또 묻는다.
  writeFileSync(join(home, "bin", "claude"), `#!${process.execPath}
if (process.argv.includes("--input-format")) process.exit(0);
const { execFileSync } = require("node:child_process"), { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
readFileSync(0);
const settings = JSON.parse(process.argv[process.argv.indexOf("--settings") + 1]), { command } = settings.hooks.PermissionRequest[0].hooks[0];
const use = (to, tool_name = "mcp__mail__send") => {
  const said = execFileSync("/bin/sh", ["-c", command], { input: JSON.stringify({ tool_name, tool_input: { to } }), encoding: "utf8" });
  appendFileSync("answers", JSON.stringify([to, JSON.parse(said).hookSpecificOutput.decision]) + "\\n");
};
const say = (event) => console.log(JSON.stringify({ session_id: "s", ...event }));
say({ type: "system", subtype: "init" });
if (process.env.MSHR_NODE) use("node");
else {
  for (const server of ["plugin_mshr_mshr", "mshr"]) use("map", "mcp__" + server + "__mshr_map");
  use("lead");
  writeFileSync("plan.yaml", "version: 1\\nnodes:\\n  mail: { title: Mail, agent: send it, runner: claude }\\n");
  for (const args of [["plan", "plan.yaml"], ["run"]]) execFileSync("msh", args);
}
say({ type: "result", is_error: false, result: "done" });
`);
  run();
  const window = await open();
  await window.hears("desk");
  window.say({ do: "start", project: null, folders: [join(home, "shop")], agent: "claude", model: null, text: "send it", files: [], apart: false, review: false, skills: [], web: false, makes: null });
  const scene = () => window.heard.findLast((one) => one.scene)?.scene;
  const answers = () => readFileSync(join(home, "shop", "answers"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
  await vi.waitFor(() => expect(scene()?.request.asks).toMatchObject([{ kind: "tool", tool: { service: "Mail", name: "send", given: [{ name: "to", value: "lead" }], lasting: false } }]), 10_000);
  // mshr 플러그인의 지도는 묻지 않고 돌려보낸다. 물으면 답할 때까지 리드가 멈춘다.
  expect(answers()).toEqual(Array(2).fill(["map", { behavior: "deny", message: expect.stringContaining("already shows the user the run map") }]));
  // 왼쪽 목록은 지도와 따로 온다.
  await vi.waitFor(() => expect(window.heard.findLast((one) => one.desk)!.desk.groups[0]).toMatchObject({ title: "Needs you", works: [{ detail: "Wants to use a tool: Mail" }] }), 5000);
  window.say({ do: "permit", key: scene().request.asks[0].key, as: "no", text: "Only draft it" });
  await vi.waitFor(() => expect(answers().slice(2)).toEqual([["lead", { behavior: "deny", message: expect.stringContaining("wrote: Only draft it") }]]), 5000);
  await vi.waitFor(() => expect(scene()?.map?.asks).toMatchObject([{ kind: "tool", id: "mail", tool: { given: [{ name: "to", value: "node" }] } }]), 10_000);
  window.say({ do: "permit", key: scene().map.asks[0].key, as: "work", text: "" });
  await vi.waitFor(() => expect(answers()[3]).toEqual(["node", { behavior: "allow" }]), 5000);
  await vi.waitFor(() => expect(scene().map.asks).toEqual([]), 5000);
}, 40_000);

describe("stop", () => {
  /** 비용이 나가는 태스크 대신, 도는 동안 줄을 더하는 명령. */
  const spent = () => (existsSync(join(home, "shop", "spent")) ? readFileSync(join(home, "shop", "spent"), "utf8").length : 0);
  /** 계획을 세워 돌린 뒤, stays면 남아서 지켜보고 아니면 할 말을 마친다. 다시 시키면 이어서 돌린다. */
  async function lead(stays: boolean, more = "") {
    writeFileSync(join(home, "bin", "claude"), `#!${process.execPath}
if (process.argv.includes("--input-format")) process.exit(0);
const { execFileSync } = require("node:child_process"), { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
appendFileSync("told", readFileSync(0, "utf8") + "\\n");
const msh = (...args) => execFileSync("msh", args);
console.log(JSON.stringify({ type: "system", subtype: "init", session_id: "s" }));
if (!process.argv.includes("--resume")) {
  writeFileSync("plan.yaml", "version: 1\\nnodes:\\n  spend:\\n    title: Spend\\n    run: while :; do printf x >> spent; sleep 0.05; done\\n" + ${JSON.stringify(more)});
  msh("plan", "plan.yaml");
}
msh("run");
if (${stays}) setInterval(() => {}, 1000);
else console.log(JSON.stringify({ type: "result", is_error: false, result: "watching", session_id: "s" }));
`);
    run();
    const window = await open();
    await window.hears("desk");
    window.say({ do: "start", project: null, folders: [join(home, "shop")], agent: "claude", model: null, text: "spend", files: [], apart: false, review: false, skills: [], web: false, makes: null });
    await window.hears("started");
    await vi.waitFor(() => expect(spent()).toBeGreaterThan(0), 10_000);
    const request = () => window.heard.findLast((one) => one.scene)?.scene.request;
    return { window, request };
  }
  const still = async () => {
    const before = spent();
    await new Promise((done) => setTimeout(done, 400));
    return spent() === before;
  };

  it("ends the tasks the lead started along with the lead, and goes on from there when asked", async () => {
    const { window, request } = await lead(true);
    await vi.waitFor(() => expect(request()).toMatchObject({ working: true, stops: true }), 8000);
    window.say({ do: "stop" });
    await vi.waitFor(() => expect(request()).toMatchObject({ working: false, stops: false, action: "resume" }), 12_000);
    expect(await still()).toBe(true);
    expect(window.heard.some((one) => one.replied)).toBe(false);

    window.say({ do: "resume" });
    await vi.waitFor(async () => expect(await still()).toBe(false), 10_000);
    window.say({ do: "stop" });
    await vi.waitFor(async () => expect([request().stops, await still()]).toEqual([false, true]), 12_000);
  }, 60_000);

  it("ends tasks that go on after the lead has said its last word", async () => {
    const { window, request } = await lead(false);
    await vi.waitFor(() => expect(request()).toMatchObject({ working: false, stops: true }), 12_000);
    window.say({ do: "stop" });
    await vi.waitFor(() => expect(request()).toMatchObject({ working: false, stops: false, action: "resume" }), 12_000);
    expect(await still()).toBe(true);
  }, 60_000);

  it("stops only the picked task, runs it again as it is, and tells the lead that rests", async () => {
    const { window, request } = await lead(false, "  greet: { title: Greet, run: echo hi >> greeted }\n  other:\n    title: Other\n    needs: [greet]\n    run: while [ ! -f go ]; do sleep 0.05; done\n");
    const task = (id: string) => window.heard.findLast((one) => one.scene?.map)?.scene.map.cells.map((cell: any) => cell.item).find((item: any) => item?.id === id);
    const greeted = () => readFileSync(join(home, "shop", "greeted"), "utf8");
    await vi.waitFor(() => expect([request().working, task("greet")?.tone, task("other")?.tone]).toEqual([false, "done", "working"]), 12_000);

    window.say({ do: "halt", id: "spend" });
    await vi.waitFor(() => expect([task("spend").tone, task("other").tone]).toEqual(["failed", "working"]), 12_000);
    expect(await still()).toBe(true);
    window.say({ do: "halt", id: "greet" });
    await vi.waitFor(() => expect(window.heard.findLast((one) => one.replied)?.replied).toMatchObject({ ok: false, note: "This task had already ended." }));

    // 뒤의 태스크도 달라지면 먼저 그것을 보이고, 그래도 하라고 하면 돌린다.
    window.say({ do: "again", ids: ["greet"], sure: false });
    const weighed = await vi.waitFor(() => window.heard.findLast((one) => one.weighed)?.weighed ?? expect.fail(), 12_000);
    expect(weighed).toMatchObject({ ids: ["greet"], title: "Run “Greet” again?", groups: [{ label: "Runs again", rows: [{ id: "other", title: "Other", tone: "working" }] }] });
    expect([weighed.groups.length, weighed.kept, greeted()]).toEqual([1, undefined, "hi\n"]);
    window.say({ do: "again", ids: ["greet"], sure: true });
    await vi.waitFor(() => expect(greeted()).toBe("hi\nhi\n"), 12_000);
    // 달라질 것이 없으면 바로 돌린다.
    window.say({ do: "again", ids: ["spend"], sure: false });
    await vi.waitFor(async () => expect(await still()).toBe(false), 12_000);
    await vi.waitFor(() => expect(readFileSync(join(home, "shop", "told"), "utf8")).toMatch(/greet[^]*spend/), 12_000);
    window.say({ do: "stop" });
    await vi.waitFor(async () => expect([request().stops, await still()]).toEqual([false, true]), 12_000);
  }, 60_000);
});
