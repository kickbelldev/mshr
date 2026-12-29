import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Requests, type Lead } from "./requests.js";

/** 진짜와 같은 줄을 찍는 가짜 claude. 받은 것을 turn-N.json에 남기고, go-N 파일이 생길 때까지 차례를 끝내지 않는다. */
const AGENT = `#!${process.execPath}
const { existsSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const argv = process.argv.slice(2), at = (n) => argv[argv.indexOf(n) + 1];
const session = argv.includes("--resume") ? at("--resume") : at("--session-id");
const out = (o) => console.log(JSON.stringify({ session_id: session, parent_tool_use_id: null, ...o }));
const turn = readdirSync(".").filter((f) => f.startsWith("turn-")).length + 1;
if (existsSync("broken")) { console.error("error: unknown option"); process.exit(1); }
out({ type: "system", subtype: "init" });
out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "msh status" } }] } });
writeFileSync("turn-" + turn + ".json", JSON.stringify({ argv, prompt: readFileSync(0, "utf8"), graph: process.env.MSHR_GRAPH, path: process.env.PATH, nested: process.env.CLAUDECODE, desktop: process.env.MSHR_DESKTOP, state: process.env.MSHR_STATE_DIR }));
setInterval(() => {
  if (!existsSync("go-" + turn)) return;
  out({ type: "result", is_error: false, result: "보고 " + turn });
  process.exit(0);
}, 10);
`;

let home: string, cwd: string, requests: Requests;
const env = () => Promise.resolve({ PATH: [join(home, "tools"), process.env.PATH].join(delimiter), CLAUDECODE: "1" });
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-desktop-")));
  cwd = join(home, "shop");
  mkdirSync(join(home, "tools"));
  mkdirSync(cwd);
  writeFileSync(join(home, "tools", "claude"), AGENT);
  chmodSync(join(home, "tools", "claude"), 0o755);
  vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
  requests = new Requests("/app/msh.mjs", env());
});
afterEach(() => {
  for (const { name } of requests.list()) requests.stop(name);
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const turns = () => readdirSync(cwd).filter((f) => f.startsWith("turn-")).length;
const turn = (n: number) => JSON.parse(readFileSync(join(cwd, `turn-${n}.json`), "utf8")) as { argv: string[]; prompt: string; graph: string; path: string; nested?: string; desktop?: string; state?: string };
const begun = (n: number) => vi.waitFor(() => { if (!existsSync(join(cwd, `turn-${n}.json`))) throw new Error(`turn ${n} has not begun`); turn(n); }, 5000);
const finish = (n: number) => writeFileSync(join(cwd, `go-${n}`), "");
const lead = () => requests.list()[0]!;
const settled = (state: Lead["state"]) => vi.waitFor(() => expect(lead().state).toBe(state), 5000);
const start = async () => {
  const place = await requests.start({ cwd, agent: "claude", text: "쿠폰을 붙여 줘" });
  await begun(1);
  return place.graph;
};

describe("Requests", () => {
  it("runs the request as its own lead on its own graph, and reports how it ended", async () => {
    const graph = await start();
    expect(lead()).toMatchObject({ name: graph, cwd, agent: "claude", state: "working", talk: [{ mine: true, text: "쿠폰을 붙여 줘" }] });
    await vi.waitFor(() => expect(lead().doing).toBe("msh status"));
    const { argv, prompt, path, nested, ...given } = turn(1);
    expect(given.graph).toBe(graph);
    expect(prompt).toContain("쿠폰을 붙여 줘");
    expect(argv).toContain("--session-id");
    // 앱의 msh가 먼저 잡히고, 앱을 띄운 Claude Code의 흔적은 넘기지 않는다.
    expect(readFileSync(join(path.split(delimiter)[0]!, "msh"), "utf8")).toContain("/app/msh.mjs");
    expect(nested).toBeUndefined();

    finish(1);
    await settled("done");
    expect(lead()).toMatchObject({ said: "보고 1", talk: [{ mine: true, text: "쿠폰을 붙여 줘" }, { mine: false, text: "보고 1" }], doing: undefined });
  });

  it("keeps the folder as it was given and as the work left it, until the work goes on", async () => {
    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(join(cwd, "mine.txt"), "이미 고치던 것");
    const graph = await start();
    const { base } = lead();
    await requests.settle(graph);
    expect(lead().end).toBeUndefined();

    finish(1);
    await settled("done");
    await requests.settle(graph);
    const { end } = lead();
    const files = (tree: string) => execFileSync("git", ["ls-tree", "--name-only", tree], { cwd, encoding: "utf8" }).trim().split("\n");
    expect([files(base!), files(end!)]).toEqual([["mine.txt"], ["go-1", "mine.txt", "turn-1.json"]]);

    writeFileSync(join(cwd, "later.txt"), "끝난 뒤에 고친 것");
    await requests.settle(graph);
    expect(lead().end).toBe(end);
    await requests.say(graph, "하나 더");
    expect(lead()).toMatchObject({ base, state: "working" });
    expect(lead().end).toBeUndefined();
  });

  it("keeps the state for the next launch of the app", async () => {
    await start();
    expect(new Requests("/app/msh.mjs", env()).list()[0]!.state).toBe("working");
    finish(1);
    await settled("done");
    expect(new Requests("/app/msh.mjs", env()).list()[0]).toMatchObject({ state: "done", said: "보고 1" });
  });

  it("holds what the user says during a turn and sends it once the turn ends", async () => {
    const graph = await start();
    await requests.say(graph, "두 장까지만");
    await requests.say(graph, "문구도 고쳐 줘");
    await requests.deliver();
    expect(lead().talk.map((t) => t.text)).toEqual(["쿠폰을 붙여 줘", "두 장까지만", "문구도 고쳐 줘"]);
    expect(turns()).toBe(1);

    finish(1);
    await settled("done");
    // 화면은 여러 곳에서 동시에 다시 읽는다: 그래도 한 번만 보낸다.
    await Promise.all([requests.deliver(), requests.deliver(), requests.wake(graph, "계속")]);
    await begun(2);
    expect(turn(2).argv).toEqual(expect.arrayContaining(["--resume", turn(1).argv[turn(1).argv.indexOf("--session-id") + 1]]));
    expect(turn(2).prompt).toContain("두 장까지만\n\n문구도 고쳐 줘");
    finish(2);
    await settled("done");
    await requests.deliver();
    expect(turns()).toBe(2);
    expect(lead().talk.map((t) => t.text)).toEqual(["쿠폰을 붙여 줘", "보고 1", "두 장까지만\n\n문구도 고쳐 줘", "보고 2"]);
  });

  it("does not wake a lead the user stopped until the user speaks again", async () => {
    const graph = await start();
    await requests.say(graph, "잠깐");
    requests.stop(graph);
    await settled("stopped");
    await requests.deliver();
    expect(turns()).toBe(1);

    await requests.say(graph, "다시 해 줘");
    await begun(2);
    expect(turn(2).prompt).toContain("잠깐\n\n다시 해 줘");
  });

  it("waits for the user to agree when the user asked to see the plan first", async () => {
    const { graph } = await requests.start({ cwd, agent: "claude", text: "쿠폰을 붙여 줘", review: true });
    await begun(1);
    expect(turn(1).prompt).toContain("look over the plan before any work starts");
    await requests.begin(graph); // 아직 계획을 세우는 중이다
    finish(1);
    await settled("done");
    expect(turns()).toBe(1);

    await requests.say(graph, "문구는 빼 줘");
    await begun(2);
    expect(turn(2).prompt).toMatch(/문구는 빼 줘[\s\S]*has not agreed to the plan yet/);
    finish(2);
    await settled("done");
    expect(lead().review).toBe(true);

    await requests.begin(graph);
    await begun(3);
    expect(turn(3).prompt).toContain("agreed to it");
    expect(lead().review).toBeUndefined();
  });

  it("tells the lead which skills the user chose, and keeps the lead from changing skills", async () => {
    await expect(requests.start({ cwd, agent: "claude", text: "쿠폰", skills: ["pdf"] })).rejects.toThrow("no longer here: pdf");
    mkdirSync(join(cwd, ".agents/skills/pdf"), { recursive: true });
    writeFileSync(join(cwd, ".agents/skills/pdf/SKILL.md"), "---\nname: pdf\ndescription: PDF 다루기\n---\n본문\n");
    await requests.start({ cwd, agent: "claude", text: "쿠폰", skills: ["pdf"] });
    await begun(1);
    expect(turn(1).prompt).toContain("The user chose these skills for this work: pdf.");
    expect(turn(1)).toMatchObject({ desktop: "1", state: join(home, "state") });
    expect(lead().skills).toEqual(["pdf"]);
  });

  it("asks for a skill draft instead of a graph, and keeps to that in later turns", async () => {
    await requests.start({ cwd, agent: "claude", text: "배포하는 법", makes: "skill" });
    await begun(1);
    expect(turn(1).prompt).toContain("msh skills draft <name>");
    expect(turn(1).prompt).not.toContain("Always plan a graph");
    finish(1);
    await settled("done");
    await requests.say(lead().name, "더 짧게");
    await begun(2);
    expect(turn(2).prompt).toMatch(/about the new skill:\n\n더 짧게\n\nChange the draft/);
    expect(turn(2).prompt).not.toContain("msh graph (msh patch");
  });

  it("shows what the agent printed when it dies, and starts over if it never opened a conversation", async () => {
    writeFileSync(join(cwd, "broken"), "");
    const { graph } = await requests.start({ cwd, agent: "claude", text: "쿠폰을 붙여 줘" });
    await settled("stopped");
    expect(lead().said).toContain("unknown option");

    rmSync(join(cwd, "broken"));
    await requests.wake(graph, "이어서");
    await begun(1);
    expect(turn(1).argv).toContain("--session-id");
    expect(turn(1).prompt).toMatch(/쿠폰을 붙여 줘[\s\S]*이어서/);
  });

  it("says which agents are installed and why one could not start", async () => {
    vi.stubEnv("PATH", "");
    requests = new Requests("/app/msh.mjs", Promise.resolve({ PATH: join(home, "tools") }));
    expect(await requests.agents()).toEqual([{ name: "claude", ready: true }, { name: "codex", ready: false }]);
    await expect(requests.start({ cwd, agent: "codex", text: "쿠폰" })).rejects.toThrow();
    expect(lead()).toMatchObject({ state: "stopped", said: expect.stringContaining("Could not start codex") });
  });
});
