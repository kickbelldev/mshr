import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { taskName } from "@mshr/codex";
import { buildPrompt, Store, type MapNode } from "@mshr/core";
import { Records, type Viewed } from "./records.js";
import type { Step } from "./steps.js";

let dir: string, events: string, store: Store, records: Records;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-records-"));
  events = join(dir, "lead.jsonl");
  store = Store.init(dir);
  records = new Records(() => ({ CODEX_HOME: join(dir, "codex") }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const node = (kind: "run" | "work", start = 0, id = "cart-page") => ({ id, kind: "agent", needs: [], phase: "working", segments: [{ kind, start, status: "running" }] } as unknown as MapNode);
const viewed = (more: Partial<Viewed> = {}): Viewed => ({ store, plan: "p1", past: false, folders: [{ path: "/work/shop", label: "" }], ...more });
const brief = (steps: Step[] | undefined) => steps?.map((step) => (step.kind === "said" ? step.text : [step.how, step.what, step.state].join(" ")));
const lines = (...events: object[]) => events.map((event) => `${JSON.stringify(event)}\n`).join("");

describe("a claude that msh runs in the background", () => {
  const said = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
  it("is read while it runs, from the start again on the next attempt", () => {
    const read = (start: number, plan = "p1") => brief(records.of(node("run", start), viewed({ plan })).steps);
    store.runDir("cart-page");
    expect(read(0)).toBeUndefined();
    writeFileSync(store.stepsPath("cart-page"), lines({ type: "system", subtype: "init", cwd: "/trees/1" }, said("볼게요."), { type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Read", input: { file_path: "/trees/1/a.ts" } }] } }));
    expect(read(0)).toEqual(["볼게요.", "read a.ts open"]);
    appendFileSync(store.stepsPath("cart-page"), lines({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "x" }] } }));
    expect(read(0)).toEqual(["볼게요.", "read a.ts done"]);
    writeFileSync(store.stepsPath("cart-page"), lines(said("다시")));
    expect(read(9)).toEqual(["다시"]);
    // 새 계획의 첫 작업은 시작 시각이 같을 수 있다.
    writeFileSync(store.stepsPath("cart-page"), lines(said("새 계획")));
    expect(read(9, "p2")).toEqual(["새 계획"]);
    expect(records.of(node("run", 9), viewed({ past: true }))).toEqual({ past: true });
  });
});

/** claude 2.1.358이 찍은 줄에서 쓰는 값만 추렸다. */
it("tells a command that was not allowed from one that ran and failed", () => {
  const call = (id: string, command: string, content: string, meta: object) => [
    { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: true }] }, tool_result_meta: [{ id, ...meta }] },
  ];
  store.runDir("cart-page");
  writeFileSync(store.stepsPath("cart-page"), lines(
    ...call("a", "node --test", "This command requires approval", { non_execution_kind: "user-rejected", permission_decision: { decision: "reject", source: "config" } }),
    ...call("b", "pnpm test", "Exit code 1", { permission_decision: { decision: "accept", source: "config" } }),
  ));
  expect(records.of(node("run"), viewed()).steps).toEqual([
    expect.objectContaining({ what: "node --test", state: "failed", refused: true }), expect.not.objectContaining({ refused: true }),
  ]);
});

it("counts the files a command says it writes, from the folder it is in", () => {
  let n = 0;
  const bash = (command: string, meta: object = {}) => {
    const id = `t${n++}`;
    return [
      { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } },
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "", is_error: "non_execution_kind" in meta }] }, tool_result_meta: [{ id, ...meta }] },
    ];
  };
  store.runDir("cart-page");
  writeFileSync(store.stepsPath("cart-page"), lines(
    { type: "system", subtype: "init", cwd: "/work/shop" },
    ...bash("sed -i s/a/b/ a.ts"), ...bash("cd web"), ...bash("touch b.ts"), ...bash("rm no.ts", { non_execution_kind: "user-rejected" }), ...bash("cd /tmp"), ...bash("touch c.ts"),
  ));
  const wrote = [...records.wrote([node("run")], viewed()).get("cart-page")!];
  expect(wrote).toEqual(expect.arrayContaining(["/work/shop/a.ts", "/work/shop/web/b.ts", "/work/shop/c.ts"]));
  expect(wrote).not.toContain("/work/shop/no.ts");
});

/** codex 0.180이 남긴 것에서 쓰는 줄과 값만 추렸다. */
it("knows which task a Claude subagent has, by the number the tool hook gives", () => {
  const at = { lead: { agent: "claude" as const, events } };
  const started = (id: string, prompt: string) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Agent", input: { prompt } }] } });
  writeFileSync(events, lines(started("call1", buildPrompt({ id: "cart-page", instruction: "만들기", upstream: [] })), { type: "system", subtype: "task_started", task_id: "a1", tool_use_id: "call1" }));
  expect([records.taskOf("a1", ["cart-page"], viewed(at)), records.taskOf("a2", ["cart-page"], viewed(at)), records.taskOf("a1", [], viewed())]).toEqual(["cart-page", undefined, undefined]);
});

describe("a subagent that a Codex lead started", () => {
  const THREAD = "01a2c1e5-b2c8-77a1-8b90-f528f6c3bac0";
  const spawned = (id: string, prompt: string | null = null) => ({ type: "item.completed", item: { type: "collab_tool_call", tool: "spawn_agent", receiver_thread_ids: [id], prompt, status: "completed" } });
  const rollout = (id = THREAD) => {
    const at = new Date(parseInt(id.replaceAll("-", "").slice(0, 12), 16));
    const day = join(dir, "codex/sessions", String(at.getFullYear()), String(at.getMonth() + 1).padStart(2, "0"), String(at.getDate()).padStart(2, "0"));
    mkdirSync(day, { recursive: true });
    return join(day, `rollout-2026-12-29T13-03-05-${id}.jsonl`);
  };
  const meta = (name: string, id = THREAD) => ({ type: "session_meta", payload: { id, cwd: "/work/shop", agent_path: `/root/${name}`, history_mode: "paginated" } });
  const item = (item: object) => ({ type: "event_msg", payload: { type: "item_completed", item } });
  const said = (text: string) => item({ type: "AgentMessage", id: "m", content: [{ type: "Text", text }] });
  const ran = (cmd: string, exit_code: number, aggregated_output: string, parsed_cmd: object[] = [{ type: "unknown", cmd }]) =>
    item({ type: "CommandExecution", id: `exec-${cmd}`, command: ["/bin/bash", "-lc", cmd], cwd: "file:///work/shop", parsed_cmd, status: exit_code ? "failed" : "completed", aggregated_output, exit_code });
  const script = (call_id: string, input: string) => ({ type: "response_item", payload: { type: "custom_tool_call", call_id, name: "exec", namespace: "functions", input } });
  const back = (call_id: string, text = "Script completed\nWall time 0.0 seconds\nOutput:\n") => ({ type: "response_item", payload: { type: "custom_tool_call_output", call_id, output: [{ type: "input_text", text }] } });
  const see = (id = "cart-page") => records.of(node("work", 0, id), viewed({ lead: { agent: "codex", events } })).steps;

  it("is found by the name msh gave it, and read while it works", () => {
    writeFileSync(events, lines(spawned(THREAD)));
    expect(see()).toBeUndefined();
    writeFileSync(rollout(), lines(meta(taskName({ id: "cart-page", claim: "c" })), said("파일부터 볼게요."), script("e1", 'const r = await tools.exec_command({cmd:"cat \\"a.txt\\""}); text(r.output);')));
    expect(brief(see())).toEqual(["파일부터 볼게요.", 'run cat "a.txt" open']);
    appendFileSync(rollout(), lines(
      ran('cat "a.txt"', 0, "one\n", [{ type: "read", cmd: "cat a.txt", name: "a.txt", path: "a.txt" }]), back("e1"),
      script("e2", 'text(await tools.apply_patch("*** Begin Patch\\n*** Update File: a.txt\\n@@\\n-one\\n+uno\\n*** End Patch"));'),
    ));
    expect(brief(see())).toEqual(["파일부터 볼게요.", "read a.txt done", "edit a.txt open"]);
    appendFileSync(rollout(), lines(
      item({ type: "FileChange", id: "p", status: "completed", changes: { "/work/shop/a.txt": { type: "update", unified_diff: "@@ -1,2 +1,2 @@\n-one\n+uno\n two\n", move_path: null }, "/work/shop/b.txt": { type: "add", content: "new\n" } } }), back("e2"),
      // 오래 걸리는 명령은 결과 없이 먼저 돌아오고, 모델은 기다리는 도구를 부른다.
      script("e3", 'await tools.exec_command({cmd:"pnpm test"})'), back("e3", "Script running with cell ID 7\n"), { type: "response_item", payload: { type: "function_call", call_id: "w", name: "wait", arguments: "{}" } },
    ));
    expect(brief(see())!.slice(2)).toEqual(["edit a.txt done", "write b.txt done", "run pnpm test open"]);
    expect(see()![2]).toMatchObject({ change: [["one\ntwo", "uno\ntwo"]] });
    appendFileSync(rollout(), lines(ran("pnpm test", 1, "1 failed"), { type: "event_msg", payload: { type: "task_complete" } }));
    expect(brief(see())!.slice(4)).toEqual(["run pnpm test failed"]);
    expect(see("cart")).toBeUndefined();
  });

  it("goes on with the next task when the subagent takes one itself", () => {
    const again = THREAD.slice(0, -1) + 1;
    const at = (minute: number, ...events: object[]) => lines(...events.map((event) => ({ timestamp: `2026-12-29T13:0${minute}:00.000Z`, ...event })));
    const wrote = (path: string) => item({ type: "FileChange", id: path, status: "completed", changes: { [path]: { type: "add", content: "" } } });
    writeFileSync(events, lines(spawned(THREAD), spawned(again)));
    writeFileSync(rollout(), at(1, meta(taskName({ id: "cart-page", claim: "1" })), said("장바구니"), wrote("a.txt")));
    writeFileSync(rollout(again), at(2, meta(taskName({ id: "pay", claim: "1" }), again), said("결제 처음")));
    expect(brief(see("pay"))).toEqual(["결제 처음"]);
    // 먼저 뜬 서브에이전트가 나중에 이어받았으면 그쪽이 지금 하는 일이다.
    appendFileSync(rollout(), at(3, ran("msh done cart-page --claim 0123abcd --next", 0, `cart-page done.\n\n${buildPrompt({ id: "pay", instruction: "만들기", upstream: [] })}`), said("결제 다시"), wrote("b.txt")));
    expect(brief(see("pay"))).toEqual(["결제 다시", "write b.txt done"]);
    expect([THREAD, "other"].map((id) => records.taskOf(id, ["cart-page", "pay"], viewed({ lead: { agent: "codex", events } })))).toEqual(["pay", undefined]);
    expect(brief(see())!.slice(0, 2)).toEqual(["장바구니", "write a.txt done"]);
    const all = records.wrote([node("work", 0, "pay"), node("work")], viewed({ lead: { agent: "codex", events } }));
    expect([...all].map(([id, paths]) => [id, [...paths]])).toEqual([["cart-page", ["/work/shop/a.txt"]], ["pay", ["/work/shop/b.txt"]]]);
  });

  it("tells which files each task changed, through a second try", () => {
    const again = THREAD.slice(0, -1) + 1;
    const wrote = (path: string, status = "completed") => item({ type: "FileChange", id: path, status, changes: { [path]: { type: "add", content: "" } } });
    writeFileSync(events, lines(spawned(THREAD), spawned(again)));
    writeFileSync(rollout(), lines(meta(taskName({ id: "cart-page", claim: "1" })), wrote("/work/shop/a.txt"), wrote("/work/shop/no.txt", "failed")));
    writeFileSync(rollout(again), lines(meta(taskName({ id: "cart-page", claim: "2" }), again), wrote("b.txt"), ran("cat > d.txt <<'EOF'\nx > y\nEOF", 0, "")));
    // 리드의 서브에이전트가 고친 것과 msh가 띄운 claude가 고친 것을 함께 센다.
    store.runDir("rules");
    writeFileSync(store.stepsPath("rules"), lines({ type: "assistant", message: { content: [{ type: "tool_use", id: "t", name: "Write", input: { file_path: "/work/shop/c.txt", content: "" } }] } }, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "ok" }] } }));
    const all = records.wrote([node("work"), node("run", 0, "rules"), node("work", 0, "other")], viewed({ lead: { agent: "codex", events } }));
    expect(Object.fromEntries([...all].map(([id, paths]) => [id, [...paths]]))).toEqual({ "cart-page": ["/work/shop/a.txt", "/work/shop/b.txt", "/work/shop/d.txt"], rules: ["/work/shop/c.txt"] });
  });

  it("is found by what it was told or by the result it recorded when it has another name", () => {
    const [told, plain, done] = [1, 2, 3].map((n) => THREAD.slice(0, -1) + n) as [string, string, string];
    const prompt = (id: string) => buildPrompt({ id, instruction: "만들기", upstream: [] });
    writeFileSync(events, lines(spawned(told, prompt("a")), spawned(plain), spawned(done)));
    writeFileSync(rollout(told), lines(meta("x", told), said("a를 해요")));
    const message = (recipient: string, id: string) => ({ type: "response_item", payload: { type: "agent_message", recipient, content: [{ type: "input_text", text: `Payload:\n${prompt(id)}` }] } });
    writeFileSync(rollout(plain), lines(meta("y", plain), message("/root/other", "z"), message("/root/y", "b"), said("b를 해요")));
    writeFileSync(rollout(done), lines(meta("z", done), said("c를 해요")));
    expect([see("a"), see("b"), see("c")].map(brief)).toEqual([["a를 해요"], ["b를 해요"], undefined]);
    appendFileSync(rollout(done), lines(ran('msh -C /work/shop -g main done c --claim secret-token --summary "ok"', 0, "")));
    expect(brief(see("c"))).toEqual(["c를 해요", 'run msh -C /work/shop -g main done c --claim … --summary "ok" done']);
  });

  it("shows the last one when a task was handed out again", () => {
    const again = THREAD.slice(0, -1) + 1;
    writeFileSync(events, lines(spawned(THREAD)));
    writeFileSync(rollout(), lines(meta(taskName({ id: "cart-page", claim: "1" })), said("처음")));
    expect(brief(see())).toEqual(["처음"]);
    appendFileSync(events, lines(spawned(again)));
    writeFileSync(rollout(again), lines(meta(taskName({ id: "cart-page", claim: "2" }), again), said("다시")));
    expect(brief(see())).toEqual(["다시"]);
  });
});
