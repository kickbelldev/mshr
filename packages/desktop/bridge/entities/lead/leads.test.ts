import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fileURLToPath } from "node:url";
import { amendWork, askWorktree, isLoose, openContext, placeOfWork, readWork, saveProject, saveWork, unappliedIn, workDir, workGraph } from "@mshr/project";
import { Handover } from "../../features/handover/handover.js";
import { Agents } from "../agent/installed.js";
import { whereIs } from "../work/state.js";
import { Leads, type Lead } from "./leads.js";
import { WORTH_A_GRAPH } from "./prompts.js";

/** 진짜와 같은 줄을 찍는 가짜 claude. 받은 것을 turn-N.json에 남기고, go-N 파일이 생길 때까지 차례를 끝내지 않는다. bill은 이 대화에 지금까지 든 비용. */
const AGENT = `#!${process.execPath}
const { existsSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const argv = process.argv.slice(2), at = (n) => argv[argv.indexOf(n) + 1];
const session = argv.includes("--resume") ? at("--resume") : at("--session-id");
const out = (o) => console.log(JSON.stringify({ session_id: session, parent_tool_use_id: null, ...o }));
if (argv.includes("--input-format")) {
  const { type, request } = JSON.parse(readFileSync(0, "utf8"));
  const models = [["default", "Default (recommended)"], ["opus", "Opus"], ["next", "Next"]].map(([value, displayName]) => ({ value, displayName }));
  console.log("a line from a plugin");
  if (type === "control_request" && request.subtype === "initialize" && at("--settings").includes("disableAllHooks")) out({ type: "control_response", response: { response: { models } } });
  process.exit(0);
}
const given = readFileSync(0, "utf8"), bill = () => (existsSync("bill") ? { total_cost_usd: Number(readFileSync("bill", "utf8")) } : {});
if (given === "/cost") { out({ type: "result", is_error: false, result: "Total cost", ...bill() }); process.exit(0); }
const turn = readdirSync(".").filter((f) => f.startsWith("turn-")).length + 1;
if (existsSync("broken")) { console.error("error: unknown option"); process.exit(1); }
out({ type: "system", subtype: "init" });
out({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command: "msh status" } }] } });
writeFileSync("turn-" + turn + ".json", JSON.stringify({ argv, prompt: given, graph: process.env.MSHR_GRAPH, path: process.env.PATH, desktop: process.env.MSHR_DESKTOP, web: process.env.MSHR_WEB, state: process.env.MSHR_STATE_DIR }));
if (existsSync("wails")) process.on("SIGTERM", () => { out({ type: "result", is_error: true, result: "interrupted" }); process.exit(143); });
if (existsSync("stubborn")) process.on("SIGTERM", () => {});
setInterval(() => {
  if (!existsSync("go-" + turn)) return;
  if (readFileSync("go-" + turn, "utf8") === "capped") { out({ type: "result", subtype: "error_max_budget_usd", is_error: true, ...bill() }); process.exit(1); }
  out({ type: "result", is_error: false, result: "보고 " + turn, ...bill() });
  process.exit(0);
}, 10);
`;

let home: string, cwd: string, leads: Leads;
const env = () => Promise.resolve({ PATH: [join(home, "tools"), process.env.PATH].join(delimiter) });
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mshr-desktop-")));
  cwd = join(home, "shop");
  mkdirSync(join(home, "tools"));
  mkdirSync(cwd);
  writeFileSync(join(home, "tools", "claude"), AGENT);
  chmodSync(join(home, "tools", "claude"), 0o755);
  vi.stubEnv("MSHR_STATE_DIR", join(home, "state"));
  leads = new Leads("/app/msh.mjs", env());
});
afterEach(async () => {
  await Promise.all(leads.list().map(({ id }) => leads.stop(id)));
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

const turns = () => readdirSync(cwd).filter((f) => f.startsWith("turn-")).length;
const turn = (n: number) => JSON.parse(readFileSync(join(cwd, `turn-${n}.json`), "utf8")) as { argv: string[]; prompt: string; graph: string; path: string; desktop?: string; state?: string };
const begun = (n: number) => vi.waitFor(() => { if (!existsSync(join(cwd, `turn-${n}.json`))) throw new Error(`turn ${n} has not begun`); turn(n); }, 5000);
const finish = (n: number) => writeFileSync(join(cwd, `go-${n}`), "");
const lead = () => leads.list()[0]!;
const settled = (state: Lead["state"]) => vi.waitFor(() => expect(lead().state).toBe(state), 5000);
const start = async () => {
  const { id } = await leads.start({ project: "shop", folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘" });
  await begun(1);
  return id;
};

describe("Leads", () => {
  it("opens the project's context folder to the lead, says how to use it once, and keeps what changed in it", async () => {
    const project = saveProject({ name: "쇼핑몰", folders: [cwd] })!;
    const dir = openContext(project);
    writeFileSync(join(dir, "AGENTS.md"), "존댓말로 쓴다.");
    const { id } = await leads.start({ project: project.id, folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘" });
    await begun(1);
    const { argv, prompt } = turn(1);
    expect(argv.slice(argv.indexOf("--add-dir"), argv.indexOf("--output-format"))).toEqual(["--add-dir", workDir(id), dir]);
    expect(prompt).toContain(dir);
    expect(prompt).toContain("존댓말로 쓴다.");
    writeFileSync(join(dir, "memory/쿠폰.md"), "하나만 쓴다.");
    finish(1);
    await settled("done");
    await leads.settle(id);
    const { context } = lead();
    expect(context).toMatchObject({ project: project.id, dir, end: expect.any(String) });
    expect(context!.end).not.toBe(context!.base);
    await leads.say(id, "하나 더");
    await begun(2);
    expect(turn(2).prompt).not.toContain(dir);
    expect(turn(2).argv).toContain(dir);
    expect(lead().context).toMatchObject({ base: context!.base });
    expect(lead().context!.end).toBeUndefined();
    finish(2);
  });

  it("stops a lead that has just ended without failing", async () => {
    const id = await start();
    finish(1);
    // 이벤트 루프를 막아, 리드가 끝났지만 앱이 아직 거두지 않은 때를 만든다.
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
    expect(await leads.stop(id)).toEqual({ ended: true, left: [] });
    await settled("done");
  });

  it("runs the request as its own lead on its own graph, and reports how it ended", async () => {
    const id = await start();
    expect(lead()).toMatchObject({ id, project: "shop", folders: [cwd], agent: "claude", state: "working" });
    expect(lead().talk()).toEqual([{ mine: true, text: "쿠폰을 붙여 줘" }]);
    await vi.waitFor(() => expect(lead().doing).toBe("msh status"));
    const { argv, prompt, path, ...given } = turn(1);
    expect(given.graph).toBe(workGraph(id));
    expect(prompt).toContain("쿠폰을 붙여 줘");
    expect(prompt).toContain(join(workDir(id), "graph.yaml"));
    expect(prompt).not.toContain("may span");
    // 언제 그래프를 쓰는지는 스킬이 정한다.
    expect(WORTH_A_GRAPH).toMatch(/^A graph saves time only[^]*holds:\n\n(- .+(\n|$)){2,}/);
    expect(WORTH_A_GRAPH).not.toMatch(/Otherwise do the work directly|^#/m);
    expect(prompt).toContain(`\n${WORTH_A_GRAPH}\n`);
    // 앱이 지도이고, Claude의 셸은 msh만 돌린다.
    expect(prompt).toContain("Do not call mshr_map");
    expect(prompt).toContain("Your shell runs msh");
    expect(argv).toContain("--session-id");
    expect(argv.slice(argv.indexOf("--add-dir"), argv.indexOf("--output-format"))).toEqual(["--add-dir", workDir(id)]);
    // 앱의 msh가 먼저 잡힌다.
    expect(readFileSync(join(path.split(delimiter)[0]!, "msh"), "utf8")).toContain("/app/msh.mjs");

    finish(1);
    await settled("done");
    expect(lead()).toMatchObject({ said: "보고 1", doing: undefined });
    expect(lead().talk()).toEqual([{ mine: true, text: "쿠폰을 붙여 줘" }, { mine: false, text: "보고 1" }]);
  });

  it("keeps the folder as it was given and as the work left it, until the work goes on", async () => {
    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(join(cwd, "mine.txt"), "이미 고치던 것");
    const id = await start();
    const { base } = lead();
    await leads.settle(id);
    expect(lead().end).toBeUndefined();

    finish(1);
    await settled("done");
    await leads.settle(id);
    const { end } = lead();
    const files = (trees: Lead["base"]) => execFileSync("git", ["ls-tree", "--name-only", trees![cwd]!], { cwd, encoding: "utf8" }).trim().split("\n");
    expect([files(base), files(end)]).toEqual([["mine.txt"], ["go-1", "mine.txt", "turn-1.json"]]);

    writeFileSync(join(cwd, "later.txt"), "끝난 뒤에 고친 것");
    await leads.settle(id);
    expect(lead().end).toEqual(end);
    await leads.say(id, "하나 더");
    expect(lead()).toMatchObject({ base, state: "working" });
    expect(lead().end).toBeUndefined();
  });

  it("opens the other folders of the work to the lead, and tells it about them", async () => {
    const web = join(home, "web");
    mkdirSync(web);
    const { id } = await leads.start({ folders: [cwd, web], agent: "claude", text: "쿠폰을 붙여 줘" });
    await begun(1);
    const { argv, prompt } = turn(1);
    expect(argv.slice(argv.indexOf("--add-dir") + 1, argv.indexOf("--output-format"))).toEqual([workDir(id), web]);
    expect(prompt).toContain(`  - ${cwd} (you start here)\n  - ${web}\n`);
  });

  describe("in a separate copy", () => {
    let place: string, id: string, ended: boolean;
    const git = (at: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: at, encoding: "utf8" }).trim();
    const text = (at: string) => readFileSync(join(at, "a.txt"), "utf8");
    const prompt = (n: number) => (JSON.parse(readFileSync(join(place, `turn-${n}.json`), "utf8")) as { prompt: string }).prompt;
    const ran = async (n: number) => {
      await vi.waitFor(() => prompt(n), 5000);
      writeFileSync(join(place, `go-${n}`), "");
      await settled("done");
      ended = await leads.settle(id);
    };
    beforeEach(async () => {
      git(cwd, "init", "-q");
      writeFileSync(join(cwd, ".gitignore"), "turn-*\ngo-*\n");
      writeFileSync(join(cwd, "a.txt"), "1\n2\n3\n4\n5\n");
      git(cwd, "add", "-A");
      git(cwd, "commit", "-qm", "first");
      ({ id } = await leads.start({ folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘", apart: true }));
      place = placeOfWork(lead()).cwd;
      await ran(1);
    });

    it("works there until the user puts the result into their folder", async () => {
      expect(place).toBe(join(workDir(id), "trees/shop"));
      expect(prompt(1)).toContain(`Do not edit the user's own folder: ${cwd}.`);
      expect(whereIs(lead())).toBeUndefined();

      await leads.say(id, "고쳐 줘");
      writeFileSync(join(place, "a.txt"), "1\n2\n3\n4\nwork\n");
      await ran(2);
      expect([whereIs(lead()), text(cwd)]).toEqual([{ at: "copy" }, "1\n2\n3\n4\n5\n"]);
      // 끝난 것은 한 번만 알린다: 설정을 나중에 바꿔도 지난 일이 저절로 들어가지 않는다.
      expect([ended, await leads.settle(id)]).toEqual([true, false]);
      expect(await new Handover(leads).apply(id)).toMatchObject({ files: ["a.txt"], clashes: [] });
      expect([whereIs(lead()), text(cwd)]).toEqual([{ at: "folder" }, "1\n2\n3\n4\nwork\n"]);

      // 다 넣은 뒤에 더 시키면 사용자의 지금 코드에서 시작하고, 바뀐 코드도 거기서부터 보인다.
      writeFileSync(join(cwd, "a.txt"), "mine\n2\n3\n4\nwork\n");
      await leads.say(id, "하나 더");
      await ran(3);
      expect(text(place)).toBe("mine\n2\n3\n4\nwork\n");
      expect(lead().base).toEqual(lead().end);
    });

    it("has the lead combine what the user changed in the same place", async () => {
      await leads.say(id, "고쳐 줘");
      writeFileSync(join(place, "a.txt"), "work\n2\n3\n4\n5\n");
      writeFileSync(join(cwd, "a.txt"), "mine\n2\n3\n4\n5\n");
      await vi.waitFor(() => prompt(2), 5000);
      await expect(new Handover(leads).apply(id)).rejects.toThrow("working on this again");
      await ran(2);
      expect(await new Handover(leads).apply(id)).toMatchObject({ files: [], clashes: ["a.txt"] });
      expect(text(cwd)).toBe("mine\n2\n3\n4\n5\n");

      expect(await new Handover(leads).combine(id)).toBeUndefined();
      await vi.waitFor(() => prompt(3), 5000);
      expect(prompt(3)).toContain("- a.txt\n");
      expect(text(place)).toMatch(/mine\n=======\nwork/);
      writeFileSync(join(place, "a.txt"), "mine and work\n2\n3\n4\n5\n");
      await ran(3);
      expect(await new Handover(leads).apply(id)).toMatchObject({ files: ["a.txt"], clashes: [] });
      expect(text(cwd)).toBe("mine and work\n2\n3\n4\n5\n");
    });

    describe("with notes in the project's context", () => {
      let project: ReturnType<typeof saveProject> & object, dir: string;
      const note = (text: string) => writeFileSync(join(dir, "memory/쿠폰.md"), text);
      const ahead = () => unappliedIn(project, dir).map(({ title, gone, files }) => [title, gone, files.map(({ path }) => path)]);
      const waiting = [["쿠폰을 붙여 줘", false, ["memory/쿠폰.md"]]];
      /** 한 차례 더 시킨다. work: 코드의 첫 줄, said: 노트의 글. */
      const more = async (n: number, { work, said }: { work?: string; said?: string }) => {
        await leads.say(id, "고쳐 줘");
        await vi.waitFor(() => prompt(n), 5000);
        if (said) note(said);
        if (work) writeFileSync(join(place, "a.txt"), `${work}\n2\n3\n4\n5\n`);
        await ran(n);
      };
      /** 그 프로젝트에 새로 맡긴 일이 처음에 듣는 말. */
      const told = async () => {
        const n = turns() + 1;
        const other = await leads.start({ folders: [cwd], agent: "claude", text: "다른 일" });
        await begun(n);
        finish(n);
        await vi.waitFor(() => expect(leads.list().find((one) => one.id === other.id)!.state).toBe("done"), 5000);
        await leads.settle(other.id);
        return turn(n).prompt;
      };
      beforeEach(() => {
        project = saveProject({ name: "쇼핑몰", folders: [cwd] })!;
        dir = openContext(project);
        note("둘까지 쓴다.\n");
      });

      it("tells the next work which ones the code does not follow, until the code is in the user's folder", async () => {
        await more(2, { work: "work", said: "하나만 쓴다.\n" });
        writeFileSync(join(cwd, "a.txt"), "mine\n2\n3\n4\n5\n");
        // 바로 반영하려 했지만 사용자도 같은 줄을 고쳤다.
        expect(await new Handover(leads).apply(id)).toMatchObject({ files: [], clashes: ["a.txt"] });
        expect(ahead()).toEqual(waiting);
        expect(prompt(2)).not.toContain("ahead of the code");
        const next = await told();
        expect(next).toContain("ahead of the code");
        expect(next).toContain(`- memory/쿠폰.md: changed by "쿠폰을 붙여 줘"`);

        writeFileSync(join(cwd, "a.txt"), "1\n2\n3\n4\n5\n");
        expect(await new Handover(leads).apply(id)).toMatchObject({ files: ["a.txt"], clashes: [] });
        expect(ahead()).toEqual([]);
        expect(await told()).not.toContain("ahead of the code");
      });

      it("counts only what changed after the last time the code went in", async () => {
        await more(2, { work: "work", said: "하나만 쓴다.\n" });
        await new Handover(leads).apply(id);
        await more(3, { work: "again" });
        expect(ahead()).toEqual([]);
        await more(4, { said: "셋까지 쓴다.\n" });
        expect(ahead()).toEqual(waiting);
        // 사용자가 노트를 되돌렸다.
        note("하나만 쓴다.\n");
        expect(ahead()).toEqual([]);
      });

      it("leaves out notes of work that changed no code, and code that came in some other way", async () => {
        await more(2, { said: "하나만 쓴다.\n" });
        expect(ahead()).toEqual([]);
        await more(3, { work: "work", said: "셋까지 쓴다.\n" });
        expect(ahead()).toEqual(waiting);
        // 풀 리퀘스트로 머지한 것을 사용자가 받아 왔다.
        writeFileSync(join(cwd, "a.txt"), "work\n2\n3\n4\n5\n");
        expect(await told()).not.toContain("ahead of the code");
        expect(ahead()).toEqual([]);
      });

      it("counts what work that is still going on has written, even before it changes the code", async () => {
        await leads.say(id, "고쳐 줘");
        await vi.waitFor(() => prompt(2), 5000);
        note("하나만 쓴다.\n");
        expect(await told()).toContain(`- memory/쿠폰.md: changed by "쿠폰을 붙여 줘"`);
        writeFileSync(join(place, "a.txt"), "work\n2\n3\n4\n5\n");
        writeFileSync(join(place, "go-2"), "");
        await vi.waitFor(() => expect(leads.list().find((one) => one.id === id)!.state).toBe("done"), 5000);
        await leads.settle(id);
        expect(ahead()).toEqual(waiting);
      });

      it("keeps telling after the work was removed, until someone corrects the note", async () => {
        await more(2, { work: "work", said: "하나만 쓴다.\n" });
        await leads.remove(id);
        expect(ahead()).toEqual([["쿠폰을 붙여 줘", true, ["memory/쿠폰.md"]]]);
        expect(await told()).toContain("its code is not coming");
        note("지금은 둘까지 쓴다.\n");
        expect(ahead()).toEqual([]);
      });
    });

    it("makes the copy again when an old one was cleared", async () => {
      await leads.say(id, "고쳐 줘");
      writeFileSync(join(place, "a.txt"), "work\n");
      await ran(2);
      const [work, old] = [readWork(id)!, Date.now() - 8 * 24 * 3_600_000];
      await new Handover(leads).apply(id);
      await leads.copies.tidy();
      expect(existsSync(place)).toBe(true);
      saveWork({ ...work, trees: readWork(id)!.trees!.map((tree) => ({ ...tree, at: old })) });
      await leads.copies.tidy();
      // 바뀐 코드는 사용자의 폴더의 것으로 남는다.
      expect([existsSync(place), placeOfWork(lead()).cwd, Object.keys(lead().base!), Object.keys(lead().end!), whereIs(lead())]).toEqual([false, cwd, [cwd], [cwd], { at: "folder" }]);

      await leads.say(id, "하나 더");
      expect(placeOfWork(lead()).cwd).toBe(place);
      await vi.waitFor(() => expect(readdirSync(place)).toContain("turn-1.json"), 5000);
      expect(text(place)).toBe("work\n");
      expect(Object.keys(lead().base!)).toEqual([place]);
    });
  });

  describe("when the lead decides where to work", () => {
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd, encoding: "utf8" }).trim();
    const given = (more = {}) => leads.start({ folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘", apart: "auto", ...more });
    /** 리드가 msh worktree로 부탁하고 차례를 마쳤다. */
    const asked = async (id: string, n = 1) => {
      await begun(n);
      askWorktree(id, "여러 파일을 크게 고쳐요.");
      finish(n);
    };
    const place = (id: string) => join(workDir(id), "trees/shop");
    const first = (id: string) => vi.waitFor(() => (JSON.parse(readFileSync(join(place(id), "turn-1.json"), "utf8")) as { argv: string[]; prompt: string }), 5000);
    beforeEach(() => {
      git("init", "-q");
      writeFileSync(join(cwd, ".gitignore"), "turn-*\ngo-*\n");
      writeFileSync(join(cwd, "a.txt"), "1\n");
      git("add", "-A");
      git("commit", "-qm", "first");
      writeFileSync(join(cwd, "a.txt"), "mine\n");
    });

    it("starts in the user's folder, and stays there unless the lead asks for a worktree", async () => {
      const { id } = await given();
      await begun(1);
      expect(turn(1).prompt).toContain("uncommitted changes in a.txt. No other work");
      finish(1);
      await settled("done");
      expect(await leads.settle(id)).toBe(true);
      await leads.deliver();
      expect([turns(), lead().trees, existsSync(place(id))]).toEqual([1, undefined, false]);
      // 더 시킬 때는 그때의 사정을 다시 알린다.
      git("commit", "-qam", "mine");
      await leads.say(id, "하나 더");
      await begun(2);
      expect(turn(2).prompt).toContain("the user has no uncommitted changes");
      finish(2);
    });

    it("moves the same conversation to a worktree once the lead asked and ended its turn", async () => {
      const { id } = await given();
      await asked(id);
      await vi.waitFor(() => expect(readFileSync(join(workDir(id), "lead.jsonl"), "utf8")).toContain("보고 1"), 5000);
      // 옮기는 사이에 끝난 일로 보이지 않는다.
      expect([lead().state, await leads.settle(id), lead().trees]).toEqual(["working", false, undefined]);
      await leads.deliver();
      const { argv, prompt } = await first(id);
      expect(argv[argv.indexOf("--resume") + 1]).toBe(turn(1).argv[turn(1).argv.indexOf("--session-id") + 1]);
      expect(prompt).toContain(`you are in it: ${place(id)}.`);
      expect(prompt).toContain(`Do not edit the user's own folder: ${cwd}.`);
      expect(prompt).not.toContain("msh worktree");
      expect(readFileSync(join(place(id), "a.txt"), "utf8")).toBe("mine\n");
      writeFileSync(join(place(id), "a.txt"), "work\n");
      writeFileSync(join(place(id), "go-1"), "");
      await settled("done");
      expect(await leads.settle(id)).toBe(true);
      expect([whereIs(lead()), readFileSync(join(cwd, "a.txt"), "utf8"), turns()]).toEqual([{ at: "copy" }, "mine\n", 1]);
      expect(lead().talk().map(({ text }) => text)).toEqual(["쿠폰을 붙여 줘", "보고 1", "The work goes on in a worktree: 여러 파일을 크게 고쳐요.", "보고 1"]);
    });

    it("waits for the user to agree to the plan before it moves", async () => {
      const { id } = await given({ review: true });
      await asked(id);
      await settled("done");
      await leads.deliver();
      expect([lead().state, existsSync(place(id))]).toEqual(["done", false]);
      await leads.begin(id);
      expect((await first(id)).prompt).toMatch(/agreed to it[^]*you are in it/);
      writeFileSync(join(place(id), "go-1"), "");
    });

    it("does not move work the user stopped until they let it go on", async () => {
      const { id } = await given();
      await asked(id);
      await vi.waitFor(() => expect(readFileSync(join(workDir(id), "lead.jsonl"), "utf8")).toContain("보고 1"), 5000);
      await leads.stop(id);
      await leads.deliver();
      expect([lead().state, existsSync(place(id))]).toEqual(["done", false]);
      await leads.wake(id, "이어서 해");
      expect((await first(id)).prompt).toMatch(/이어서 해[^]*you are in it/);
      writeFileSync(join(place(id), "go-1"), "");
    });

    it("tells the lead about other work running in the same folder, but not about work in a worktree", async () => {
      const apart = await leads.start({ folders: [cwd], agent: "claude", text: "환불을 고쳐 줘", apart: true });
      const { id } = await given();
      await begun(1);
      expect(turn(1).prompt).toContain("No other work from the app is running");
      const other = await leads.start({ folders: [cwd], agent: "claude", text: "검색을 고쳐 줘", apart: "auto" });
      await begun(2);
      expect(turn(2).prompt).toContain(`running in this same folder: "쿠폰을 붙여 줘". If you will change any file, use a worktree.`);
      for (const one of [apart.id, id, other.id]) await leads.stop(one);
    });

    it("leaves nothing to decide when the user chose, or when there is no repository", async () => {
      await given({ apart: false });
      await begun(1);
      rmSync(join(cwd, ".git"), { recursive: true });
      await given();
      await begun(2);
      expect([turn(1), turn(2)].map(({ prompt }) => prompt.includes("Where to work"))).toEqual([false, false]);
    });
  });

  describe("with a setup command", () => {
    let api: string, web: string;
    const git = (at: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: at, encoding: "utf8" }).trim();
    const repo = (name: string) => {
      const at = join(home, name);
      mkdirSync(at);
      git(at, "init", "-q");
      writeFileSync(join(at, ".gitignore"), "turn-*\ngo-*\ndeps\n");
      writeFileSync(join(at, "lock"), "1\n");
      git(at, "add", "-A");
      git(at, "commit", "-qm", "first");
      return at;
    };
    const given = (setup: Record<string, string>, more = {}) => {
      const { id: project } = saveProject({ name: "shop", folders: [api, web], setup })!;
      return leads.start({ project, folders: [api, web], agent: "claude", text: "쿠폰을 붙여 줘", apart: true, ...more });
    };
    const place = (name: string) => join(workDir(lead().id), "trees", name);
    const prompt = async (n: number, at = place("api")) => {
      const path = join(at, `turn-${n}.json`);
      return vi.waitFor(() => (JSON.parse(readFileSync(path, "utf8")) as { prompt: string }).prompt, 5000);
    };
    const end = async (n: number) => { writeFileSync(join(place("api"), `go-${n}`), ""); await settled("done"); };
    beforeEach(() => {
      [api, web] = [repo("api"), repo("web")];
      // 준비 명령을 돌리고 리드를 띄우는 프로그램. pnpm build가 만든다.
      leads = new Leads("/app/msh.mjs", env(), fileURLToPath(new URL("../../../dist/bridge.mjs", import.meta.url)));
    });

    it("runs it in each new copy before the lead, and does not count what it changed", async () => {
      await given({ [api]: "echo 2 > lock; while [ ! -e deps ]; do sleep 0.05; done; echo graph=$MSHR_GRAPH", [web]: "echo web > deps" });
      await vi.waitFor(() => expect(lead()).toMatchObject({ state: "working", setup: expect.stringContaining("echo 2 > lock") }), 5000);
      expect(existsSync(join(place("api"), "turn-1.json"))).toBe(false);
      // 준비하는 동안 한 말은 리드의 차례가 끝나면 전한다.
      await leads.say(lead().id, "하나 더");
      writeFileSync(join(place("api"), "deps"), "");
      expect(await prompt(1)).toMatch(/It worked, so do not run it again unless something turns out to be missing\.$/);
      expect(lead().setup).toBeUndefined();
      expect([readFileSync(join(place("api"), "lock"), "utf8"), readFileSync(join(place("web"), "deps"), "utf8"), existsSync(join(api, "deps"))]).toEqual(["2\n", "web\n", false]);
      expect(readFileSync(join(workDir(lead().id), "setup.log"), "utf8")).toContain("graph=\n");
      await end(1);
      await leads.settle(lead().id);
      expect([lead().end, whereIs(lead())]).toEqual([lead().base, undefined]);
      expect(lead().talk().map(({ text }) => text)).toEqual(["쿠폰을 붙여 줘", "보고 1", "하나 더"]);

      // 이미 만든 worktree에서는 다시 돌리지 않는다.
      await leads.deliver();
      expect(await prompt(2)).not.toContain("setup command");
      await end(2);
    });

    it("starts the lead anyway when it fails, and tells both the lead and the user", async () => {
      await given({ [api]: "echo no such package; echo at all; exit 3", [web]: "echo ok > deps" });
      const said = await prompt(1);
      expect(said).toContain(`- \`echo no such package; echo at all; exit 3\` in ${place("api")} (exit 3)`);
      expect(said).toContain(join(workDir(lead().id), "setup.log"));
      expect(existsSync(join(place("web"), "deps"))).toBe(true);
      await end(1);
      expect(lead().talk()).toEqual([{ mine: true, text: "쿠폰을 붙여 줘" }, { mine: false, failed: true, text: expect.stringContaining("api $ echo no such package; echo at all; exit 3\nno such package\nat all\n(exit 3)") }, { mine: false, text: "보고 1" }]);
    });

    it("starts over if it was stopped halfway, and does not run in the user's own folder", async () => {
      const { id } = await given({ [api]: "echo run >> deps; [ -e go ] || sleep 60" });
      await vi.waitFor(() => expect(readFileSync(join(place("api"), "deps"), "utf8")).toBe("run\n"), 5000);
      await leads.stop(id);
      await settled("stopped");
      writeFileSync(join(place("api"), "go"), "");
      await leads.wake(id, "이어서 해");
      expect(await prompt(1)).toMatch(/쿠폰을 붙여 줘[^]*이어서 해[^]*It worked/);
      expect(readFileSync(join(place("api"), "deps"), "utf8")).toBe("run\nrun\n");
      await end(1);

      const own = await given({ [api]: "touch deps" }, { apart: false });
      await vi.waitFor(() => expect(existsSync(join(api, "turn-1.json"))).toBe(true), 5000);
      expect([own.trees, existsSync(join(api, "deps"))]).toEqual([undefined, false]);
    });
  });

  it("goes on in its new project when the work is moved while it runs", async () => {
    const id = await start();
    amendWork(id, { project: "tools" });
    await leads.say(id, "하나 더");
    expect(lead()).toMatchObject({ project: "tools", state: "working" });
    finish(1);
    await settled("done");
    await leads.deliver();
    await begun(2);
    expect(turn(2).graph).toBe(workGraph(id));
    expect(readWork(id)!.project).toBe("tools");
  });

  it("takes over the leads of the app's first version, with their graphs where they were", async () => {
    const id = await start();
    finish(1);
    await settled("done");
    const { agent, session, process } = JSON.parse(readFileSync(join(workDir(id), "lead.json"), "utf8"));
    const old = "ask-20260101000000-ab12";
    writeFileSync(join(home, "state/desktop", `${old}.json`), JSON.stringify({ name: old, cwd, agent, text: "예전 요청", at: 1, session, process, base: "abc" }));
    writeFileSync(join(home, "state/desktop", `${old}.jsonl`), readFileSync(join(workDir(id), "lead.jsonl")));
    leads = new Leads("/app/msh.mjs", env());
    const taken = leads.list().find((one) => one.text === "예전 요청")!;
    expect(taken).toMatchObject({ id: "20260101000000-ab12", folders: [cwd], state: "done", said: "보고 1", base: { [cwd]: "abc" } });
    expect(placeOfWork(taken)).toEqual({ cwd, graph: old });
    expect(readdirSync(join(home, "state/desktop"))).toEqual(["bin"]);
    // 옮긴 뒤에 다시 열어도 새로 받아들이지 않는다.
    amendWork(taken.id, { project: "shop" });
    expect(new Leads("/app/msh.mjs", env()).list().find((one) => one.id === taken.id)!.project).toBe("shop");
  });

  it("leaves out a work that has no lead", () => {
    saveWork({ id: "20260101000000-ab12", folders: [cwd], text: "", at: 1, graph: { root: cwd, name: "" } });
    expect(leads.list()).toEqual([]);
  });

  it("leads work that began outside the app, where it was", async () => {
    execFileSync("git", ["init", "-q"], { cwd });
    writeFileSync(join(cwd, "half.txt"), "하다 만 것");
    const work = saveWork({ id: "20261229100000-abcd", folders: [cwd], text: "", at: 1, graph: { root: cwd, name: "coupon" } });
    const joined = leads.join(work, { agent: "claude", text: "마저 해 줘", taken: false });
    // 폴더를 읽는 동안에 더 쓴 말도 첫 차례에 함께 간다.
    expect(lead()).toMatchObject({ id: work.id, state: "working" });
    await leads.say(work.id, "테스트도");
    await joined;
    await begun(1);
    const { prompt, graph, argv } = turn(1);
    expect([graph, argv.includes("--session-id")]).toEqual(["coupon", true]);
    for (const text of ["msh resume", "Leave a step alone", "마저 해 줘\n\n테스트도"]) expect(prompt).toContain(text);
    expect(prompt).not.toContain("graph.yaml");
    expect(lead().base).toHaveProperty([cwd]);
    finish(1);
    await settled("done");
    expect(lead().talk()).toEqual([{ mine: true, text: "마저 해 줘\n\n테스트도" }, { mine: false, text: "보고 1" }]);
    // 다음 말은 같은 대화로 간다.
    await leads.join(work, { agent: "claude", text: "하나 더", taken: false });
    await begun(2);
    expect(turn(2).argv).toContain("--resume");
    expect(turn(2).prompt).not.toContain("msh resume");
  });

  it("takes back what the earlier agent held when the user says it is gone", async () => {
    const work = saveWork({ id: "20261229100000-abcd", folders: [cwd], text: "", at: 1, graph: { root: cwd, name: "" } });
    await leads.join(work, { agent: "claude", text: "이어서", taken: true });
    await begun(1);
    expect(turn(1).prompt).toContain("msh release <id>");
    expect(turn(1).prompt).not.toContain("Leave a step alone");
  });

  it("keeps the state for the next launch of the app", async () => {
    await start();
    expect(new Leads("/app/msh.mjs", env()).list()[0]!.state).toBe("working");
    finish(1);
    await settled("done");
    expect(new Leads("/app/msh.mjs", env()).list()[0]).toMatchObject({ state: "done", said: "보고 1" });
  });

  it("holds what the user says during a turn and sends it once the turn ends", async () => {
    const id = await start();
    await leads.say(id, "두 장까지만");
    await leads.say(id, "문구도 고쳐 줘");
    await leads.deliver();
    expect(lead().talk().map((t) => t.text)).toEqual(["쿠폰을 붙여 줘", "두 장까지만", "문구도 고쳐 줘"]);
    expect(turns()).toBe(1);

    finish(1);
    await settled("done");
    // 화면은 여러 곳에서 동시에 다시 읽는다: 그래도 한 번만 보낸다.
    await Promise.all([leads.deliver(), leads.deliver(), leads.wake(id, "계속")]);
    await begun(2);
    expect(turn(2).argv).toEqual(expect.arrayContaining(["--resume", turn(1).argv[turn(1).argv.indexOf("--session-id") + 1]]));
    expect(turn(2).prompt).toContain("두 장까지만\n\n문구도 고쳐 줘");
    finish(2);
    await settled("done");
    await leads.deliver();
    expect(turns()).toBe(2);
    expect(lead().talk().map((t) => t.text)).toEqual(["쿠폰을 붙여 줘", "보고 1", "두 장까지만\n\n문구도 고쳐 줘", "보고 2"]);
  });

  it("does not wake a lead the user stopped until the user speaks again", async () => {
    const id = await start();
    await leads.say(id, "잠깐");
    expect(await leads.stop(id)).toEqual({ ended: true, left: [] });
    expect(lead().state).toBe("stopped");
    await leads.deliver();
    expect(turns()).toBe(1);

    await leads.say(id, "다시 해 줘");
    await begun(2);
    expect(turn(2).prompt).toContain("잠깐\n\n다시 해 줘");
  });

  it("does not take the error a stopped lead leaves as its end, and keeps what the user said for later", async () => {
    writeFileSync(join(cwd, "wails"), "");
    const id = await start();
    await leads.say(id, "잠깐");
    await leads.stop(id);
    expect(lead().state).toBe("stopped");
    await leads.deliver();
    expect(turns()).toBe(1);
    await leads.wake(id, "계속");
    await begun(2);
    expect(lead().state).toBe("working");
  });

  describe("with a cost limit", () => {
    const bill = (usd: number) => writeFileSync(join(cwd, "bill"), String(usd));
    const budget = (n: number) => { const { argv } = turn(n), at = argv.indexOf("--max-budget-usd"); return at < 0 ? undefined : argv[at + 1]; };
    const capped = (n: number) => writeFileSync(join(cwd, `go-${n}`), "capped");
    const limited = async (limit = 5) => {
      const { id } = await leads.start({ folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘", limit });
      await begun(1);
      return id;
    };

    it("gives each turn only what is left, and holds what is said once nothing is", async () => {
      const id = await limited();
      expect([budget(1), turn(1).prompt]).toEqual(["5.00", expect.stringContaining("The user set a cost limit on this work.")]);
      expect(lead()).toMatchObject({ limit: 5, spent: 0 });
      bill(3.2);
      finish(1);
      await settled("done");
      expect(lead()).toMatchObject({ spent: 3.2 });
      expect(lead().capped).toBeUndefined();

      await leads.say(id, "더 해 줘");
      await begun(2);
      expect(budget(2)).toBe("1.80");
      await leads.say(id, "문구도");
      bill(5.4);
      capped(2);
      await settled("stopped");
      expect(lead()).toMatchObject({ spent: 5.4, capped: { waits: true } });
      await leads.deliver();
      await leads.say(id, "색도");
      await leads.wake(id, "지도에서 답했다");
      expect(turns()).toBe(2);
      expect(lead().talk().map((t) => t.text).slice(-2)).toEqual(["문구도", "색도"]);

      await leads.raise(id, 10);
      await begun(3);
      expect(budget(3)).toBe("4.60");
      expect(turn(3).prompt).toMatch(/지도에서 답했다[^]*문구도\n\n색도/);
      expect(lead()).toMatchObject({ state: "working", limit: 10 });
      expect(lead().capped).toBeUndefined();
    });

    it("counts a turn the user stopped by asking for its cost, once however many ask", async () => {
      const id = await limited();
      bill(5);
      await leads.stop(id);
      await Promise.all([leads.wake(id, "계속"), leads.say(id, "더"), leads.deliver()]);
      expect(turns()).toBe(1);
      expect(lead()).toMatchObject({ state: "stopped", spent: 5, capped: { waits: true } });
      expect(readFileSync(join(workDir(id), "lead.jsonl"), "utf8").match(/mshr\.cost/g)).toHaveLength(1);

      await leads.raise(id, undefined);
      await begun(2);
      expect([budget(2), lead().spent]).toEqual([undefined, undefined]);
    });

    it("just goes on when nothing waited, but not before the user agrees to the plan", async () => {
      const { id } = await leads.start({ folders: [cwd], agent: "claude", text: "쿠폰", limit: 1, review: true });
      await begun(1);
      bill(1);
      finish(1);
      await settled("done");
      await leads.begin(id);
      await leads.raise(id, 2);
      expect(turns()).toBe(1);
      await leads.begin(id);
      await begun(2);
      expect(budget(2)).toBe("1.00");
      bill(2);
      capped(2);
      await settled("stopped");
      await leads.raise(id, 5);
      await begun(3);
      expect(budget(3)).toBe("3.00");
    });
  });

  it("stops a lead that is still being started, and one that does not listen", async () => {
    writeFileSync(join(cwd, "stubborn"), "");
    const id = await start();
    finish(1);
    await settled("done");
    const again = leads.wake(id, "계속");
    expect(lead().state).toBe("working");
    const stopping = leads.stop(id);
    expect(leads.busy).toBe(true);
    await Promise.all([again, stopping]);
    expect(await stopping).toEqual({ ended: true, left: [] });
    expect(lead().state).not.toBe("working");
    expect(leads.busy).toBe(false);
  }, 15_000);

  it("waits for the user to agree when the user asked to see the plan first", async () => {
    const { id } = await leads.start({ folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘", review: true });
    await begun(1);
    expect(turn(1).prompt).toContain("look over the plan before any work starts");
    await leads.begin(id); // 아직 계획을 세우는 중이다
    finish(1);
    await settled("done");
    expect(turns()).toBe(1);

    await leads.say(id, "문구는 빼 줘");
    await begun(2);
    expect(turn(2).prompt).toMatch(/문구는 빼 줘[\s\S]*has not agreed to the plan yet/);
    finish(2);
    await settled("done");
    expect(lead().review).toBe(true);

    await leads.begin(id);
    await begun(3);
    expect(turn(3).prompt).toContain("agreed to it");
    expect(lead().review).toBeUndefined();
  });

  it("tells the lead which skills the user chose, and keeps the lead from changing skills", async () => {
    await expect(leads.start({ folders: [cwd], agent: "claude", text: "쿠폰", skills: ["pdf"] })).rejects.toThrow("no longer here: pdf");
    mkdirSync(join(cwd, ".agents/skills/pdf"), { recursive: true });
    writeFileSync(join(cwd, ".agents/skills/pdf/SKILL.md"), "---\nname: pdf\ndescription: PDF 다루기\n---\n본문\n");
    await leads.start({ folders: [cwd], agent: "claude", text: "쿠폰", skills: ["pdf"] });
    await begun(1);
    expect(turn(1).prompt).toContain("The user chose these skills for this work: pdf.");
    expect(turn(1)).toMatchObject({ desktop: "1", state: join(home, "state") });
    expect(lead().skills).toEqual(["pdf"]);
  });

  it("works in a folder of its own when the user gave none, and deletes it with the work", async () => {
    await expect(leads.start({ folders: [], agent: "claude", text: "조사", skills: ["pdf"] })).rejects.toThrow("no longer here: pdf");
    expect(leads.list()).toEqual([]);
    const { id } = await leads.start({ folders: [], agent: "claude", text: "회의록 도구를 비교해 줘", web: true });
    cwd = join(workDir(id), "results");
    await begun(1);
    expect(lead()).toMatchObject({ folders: [cwd], web: true });
    expect(isLoose(lead())).toBe(true);
    expect(turn(1)).toMatchObject({ web: "1", argv: expect.arrayContaining(["WebSearch", "WebFetch"]), prompt: expect.stringContaining("The user gave no folder.") });
    finish(1);
    await settled("done");
    await leads.remove(id);
    expect(existsSync(cwd)).toBe(false);
  });

  it("tells the lead that a schedule started it and what ran before, and starts nothing when a folder is gone", async () => {
    const ask = { folders: [cwd], agent: "claude" as const, text: "주문을 확인해 줘", schedule: "daily" };
    await expect(leads.start({ ...ask, folders: [cwd, join(home, "gone")] })).rejects.toThrow(join(home, "gone"));
    expect(leads.list()).toEqual([]);
    const { id } = await leads.start(ask);
    await begun(1);
    expect(turn(1).prompt).toContain("at a time the user set in advance");
    expect(turn(1).prompt).not.toContain("The run before this one");
    finish(1);
    await settled("done");
    await leads.start(ask);
    await begun(2);
    expect(turn(2).prompt).toContain(`msh -g @${id} status`);
  });

  it("opens the web only when the user allows it", async () => {
    await start();
    expect(isLoose(lead())).toBe(false);
    expect(turn(1)).toMatchObject({ web: "", argv: expect.not.arrayContaining(["WebSearch"]), prompt: expect.not.stringContaining("gave no folder") });
  });

  it("shows the lead a plan of one step that msh takes as it is", async () => {
    await start();
    const plan = /```yaml\n([^]*?)```/.exec(turn(1).prompt)![1]!;
    writeFileSync(join(cwd, "plan.yaml"), plan);
    const msh = (...args: string[]) => execFileSync(process.execPath, [fileURLToPath(new URL("../../../../cli/dist/index.js", import.meta.url)), "-C", cwd, ...args], { encoding: "utf8" });
    expect(msh("plan", "plan.yaml", "--strict")).toContain("planned 2 nodes (1 run, 1 agent)");
    msh("run");
    msh("wait");
    expect(msh("next", "work")).toMatch(/msh done work --claim \S+/);
  });

  it("asks for a skill draft instead of a graph, and keeps to that in later turns", async () => {
    await leads.start({ folders: [cwd], agent: "claude", text: "배포하는 법", makes: "skill" });
    await begun(1);
    expect(turn(1).prompt).toContain("msh skills draft <name>");
    expect(turn(1).prompt).not.toContain("How to do it");
    finish(1);
    await settled("done");
    await leads.say(lead().id, "더 짧게");
    await begun(2);
    expect(turn(2).prompt).toMatch(/about the new skill:\n\n더 짧게\n\nChange the draft/);
    expect(turn(2).prompt).not.toContain("msh graph (msh patch");
  });

  it("shows what the agent printed when it dies, and starts over if it never opened a conversation", async () => {
    writeFileSync(join(cwd, "broken"), "");
    const { id } = await leads.start({ folders: [cwd], agent: "claude", text: "쿠폰을 붙여 줘" });
    await settled("stopped");
    expect(lead().said).toContain("unknown option");

    rmSync(join(cwd, "broken"));
    await leads.wake(id, "이어서");
    await begun(1);
    expect(turn(1).argv).toContain("--session-id");
    expect(turn(1).prompt).toMatch(/쿠폰을 붙여 줘[\s\S]*이어서/);
  });

  it("keeps Codex off login shells, which would put the user's own msh before the app's", async () => {
    writeFileSync(join(home, "tools", "codex"), `#!${process.execPath}
require("node:fs").writeFileSync("codex.json", JSON.stringify({ argv: process.argv.slice(2), path: process.env.PATH }));
console.log(JSON.stringify({ type: "thread.started", thread_id: "t1" }));
console.log(JSON.stringify({ type: "turn.completed" }));
`);
    chmodSync(join(home, "tools", "codex"), 0o755);
    const ran = () => JSON.parse(readFileSync(join(cwd, "codex.json"), "utf8")) as { argv: string[]; path: string };
    const { id } = await leads.start({ folders: [cwd], agent: "codex", text: "쿠폰" });
    await settled("done");
    expect(ran().argv.join(" ")).toContain("-c allow_login_shell=false");
    expect(readFileSync(join(ran().path.split(delimiter)[0]!, "msh"), "utf8")).toContain("/app/msh.mjs");

    rmSync(join(cwd, "codex.json"));
    await leads.say(id, "더");
    await vi.waitFor(() => expect(ran().argv.slice(-3)).toEqual(["resume", "t1", "-"]), 5000);
    expect(ran().argv.join(" ")).toContain("-c allow_login_shell=false");
    await settled("done");
  });

  it("ends a lead that is done but for a shell it left on, unless an agent still works or waits for the user", async () => {
    // 차례를 마치고도 남는 claude. behind: 뒤에서 도는 것.
    writeFileSync(join(home, "tools", "claude"), `#!${process.execPath}
if (process.argv.includes("--input-format")) process.exit(0);
const out = (o) => console.log(JSON.stringify({ session_id: "s", ...o }));
const { existsSync, readFileSync } = require("node:fs");
out({ type: "system", subtype: "init" });
const behind = (task_type) => out({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_type }] });
behind("local_agent");
out({ type: "result", is_error: false, result: "보고" });
setInterval(() => { if (existsSync("left")) { require("node:fs").rmSync("left"); behind("local_bash"); } }, 10);
`);
    const { id } = await leads.start({ folders: [cwd], agent: "claude", text: "서버를 켜 줘" });
    const events = join(workDir(id), "lead.jsonl");
    await vi.waitFor(() => expect(lead().said).toBe("보고"), 5000);
    const idle = (minutes: number) => utimesSync(events, new Date(), new Date(Date.now() - minutes * 60_000));
    const swept = async () => { await leads.sweep(); return lead().state; };
    idle(11);
    expect(await swept()).toBe("working");
    writeFileSync(join(cwd, "left"), "");
    await vi.waitFor(() => expect(readFileSync(events, "utf8")).toContain("local_bash"), 5000);
    expect(await swept()).toBe("working");
    idle(11);
    await leads.sweep();
    await settled("done");
  });

  it("keeps attached files with the work, and shows only their names", async () => {
    const shot = join(home, "shot.png");
    writeFileSync(shot, "처음");
    const { id } = await leads.start({ folders: [cwd], agent: "claude", model: "opus", text: "이렇게 겹쳐 보여요\n\n고쳐 줘", files: [shot] });
    await begun(1);
    const kept = join(workDir(id), "files", "shot.png");
    expect(turn(1).prompt).toContain(`Attached files:\n- ${kept}`);
    expect(lead().talk()[0]!.text).toBe("이렇게 겹쳐 보여요\n\n고쳐 줘\n\nAttached files:\n- shot.png");
    finish(1);
    await settled("done");

    // 이름이 같아도 앞의 것을 덮지 않고, 모델은 이어 할 때도 같다.
    writeFileSync(shot, "다음");
    await leads.say(id, "", [shot]);
    await begun(2);
    expect(turn(2).prompt).toContain(join(workDir(id), "files", "shot-2.png"));
    expect(readFileSync(kept, "utf8")).toBe("처음");
    for (const n of [1, 2]) expect(turn(n).argv.slice(0, 3)).toEqual(["-p", "--model", "opus"]);
  });

  it("offers the models that Claude Code itself lists, and none when it does not answer", async () => {
    let agents = new Agents(env());
    const claude = async () => (await agents.list())[0]!;
    expect(await claude()).toEqual({ name: "claude", ready: true, models: [{ id: "opus", label: "Opus" }, { id: "next", label: "Next" }] });

    writeFileSync(join(home, "tools", "claude"), "#!/bin/sh\necho 'error: unknown option' >&2\nexit 1\n");
    expect((await claude()).models).toHaveLength(2);
    // 오래되어 다시 묻는 동안에도 앞의 것을 바로 준다.
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3_600_000);
    expect((await claude()).models).toHaveLength(2);
    await vi.waitFor(async () => expect((await claude()).models).toEqual([]));
    later.mockRestore();
    agents = new Agents(env());
    expect(await claude()).toEqual({ name: "claude", ready: true, models: [] });
  });

  it("offers the Codex models that Codex itself last listed", async () => {
    vi.stubEnv("PATH", "");
    writeFileSync(join(home, "models_cache.json"), JSON.stringify({ models: [
      { slug: "b", display_name: "B", visibility: "list", priority: 2 }, { slug: "h", display_name: "H", visibility: "hide", priority: 0 }, { slug: "a", display_name: "A", visibility: "list", priority: 1 },
    ] }));
    writeFileSync(join(home, "tools", "codex"), "");
    chmodSync(join(home, "tools", "codex"), 0o755);
    expect((await new Agents(Promise.resolve({ PATH: join(home, "tools"), CODEX_HOME: home })).list())[1]!.models).toEqual([{ id: "a", label: "A" }, { id: "b", label: "B" }]);
  });

  it("says which agents are installed and why one could not start", async () => {
    vi.stubEnv("PATH", "");
    const env = Promise.resolve({ PATH: join(home, "tools") });
    leads = new Leads("/app/msh.mjs", env);
    expect(await new Agents(env).list()).toEqual([{ name: "claude", ready: true, models: expect.arrayContaining([{ id: "opus", label: "Opus" }]) }, { name: "codex", ready: false, models: [] }]);
    await expect(leads.start({ folders: [cwd], agent: "codex", text: "쿠폰" })).rejects.toThrow();
    expect(lead()).toMatchObject({ state: "stopped", said: expect.stringContaining("Could not start codex") });
  });
});
