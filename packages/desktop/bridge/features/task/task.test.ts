import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildPrompt, summarize, type MapNode } from "@mshr/core";
import { ClaudeLead } from "../../entities/agent/claude-steps.js";
import type { Did, Step } from "../../entities/agent/steps.js";
import { changedLines, doingNow, taskOf, type TaskNow } from "./task.js";

let dir: string, log: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mshr-task-"));
  log = join(dir, "log");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const node = (phase: "working" | "done" | "failed" | "pending", extra: Partial<MapNode> = {}): MapNode => ({
  id: "cart", kind: "agent", text: "쿠폰 칸 만들기", needs: [], origin: 0, phase,
  status: { working: "running", done: "succeeded", failed: "failed", pending: "pending" }[phase],
  segments: phase === "pending" ? [] : [{ kind: extra.kind === "run" ? "run" : "work", start: 0, status: "running", client: "claude-code" }], ...extra,
} as MapNode);
const command = (phase: "working" | "done" | "failed", summary?: string) => node(phase, { kind: "run", text: "pnpm test", summary });

/** claude -p --output-format stream-json이 찍는 줄. */
const line = (type: "assistant" | "user", parent: string | null, ...content: object[]) => `${JSON.stringify({ type, parent_tool_use_id: parent, message: { content } })}\n`;
const text = (text: string) => ({ type: "text", text });
const use = (id: string, name: string, input: object) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, is_error = false) => ({ type: "tool_result", tool_use_id: id, content, is_error });
const hand = (call: string, id: string) => use(call, "Agent", { description: `msh ${id}`, run_in_background: true, prompt: buildPrompt({ id, title: "장바구니 화면", instruction: "만들기", upstream: [] }) });

const VITEST = `
 RUN  v4.0.1 /work/shop

 \x1b[31m❯\x1b[39m src/apply.test.ts (24 tests | 1 failed) 12ms
   \x1b[31m×\x1b[39m 둘을 함께 쓰면 정액을 먼저 뺀다 4ms

 FAIL  src/apply.test.ts > 둘을 함께 쓰면 정액을 먼저 뺀다
AssertionError: expected 17000 to be 17100 // Object.is equality

- Expected
+ Received

 ❯ src/apply.test.ts:41:17
     41|   expect(total).toBe(17100);

 Test Files  1 failed (1)
      Tests  1 failed | 23 passed (24)
   Duration  312ms
`;

describe("what a command printed", () => {
  it("opens a failed command at the reason, and keeps the whole log one press away", () => {
    writeFileSync(log, VITEST);
    const [error, full] = taskOf(command("failed", summarize(1, VITEST)), { log }).views;
    expect(error).toMatchObject({ label: "Error", title: "AssertionError: expected 17000 to be 17100 // Object.is equality", about: "exit 1 · Tests  1 failed | 23 passed (24)" });
    expect(error!.excerpt!.slice(0, 2)).toEqual([
      { text: " FAIL  src/apply.test.ts > 둘을 함께 쓰면 정액을 먼저 뺀다", look: "error" },
      { text: "AssertionError: expected 17000 to be 17100 // Object.is equality", look: "error" },
    ]);
    expect(error!.excerpt).toContainEqual({ text: "     41|   expect(total).toBe(17100);" });
    // 색 표시는 빼고 보인다.
    expect(full).toMatchObject({ label: "Full log" });
    expect(full!.log).toContainEqual({ text: "   × 둘을 함께 쓰면 정액을 먼저 뺀다 4ms", look: "error" });
  });

  it("follows a running command to its last lines", () => {
    const view = () => taskOf(command("working"), { log }).views[0];
    writeFileSync(log, "");
    expect(taskOf(command("working"), {})).toMatchObject({ live: true, views: [{ note: "Nothing printed yet." }] });
    appendFileSync(log, Array.from({ length: 30 }, (_, i) => `step ${i}\n`).join(""));
    expect(view()!.excerpt!.at(-1)).toEqual({ text: "step 29" });
    appendFileSync(log, "10%\r90%\r");
    expect(view()!.excerpt!.at(-1)).toEqual({ text: "90%" });
    // 도는 중에는 error라는 글자가 있어도 실패가 아니다.
    appendFileSync(log, "\nerror: retrying\n");
    expect(view()).toMatchObject({ label: "Output" });
    expect(view()!.excerpt!.at(-1)).toEqual({ text: "error: retrying" });
  });

  it("shows the end when nothing says why it failed", () => {
    writeFileSync(log, "one\ntwo\n");
    expect(taskOf(command("failed", "exit 3\ntwo"), { log }).views[0]).toMatchObject({ title: "two", about: "exit 3", excerpt: [{ text: "one" }, { text: "two" }] });
  });

  it("says that an earlier run has no log, and shows nothing for a task that has not started", () => {
    writeFileSync(log, "다음 계획의 로그");
    expect(taskOf(command("done"), { log, past: true }).views).toEqual([{ label: "Output", note: "The log of an earlier run is not kept." }]);
    expect(taskOf(node("pending"), { log }).views).toEqual([]);
  });
});

describe("what a subagent did", () => {
  const written = () => [
    line("assistant", null, text("나눠 맡깁니다."), hand("A", "cart"), hand("B", "copy")),
    line("user", null, result("A", "launched")),
    line("assistant", "A", text("쿠폰 칸을 결제 금액 위에 둘게요.")),
    line("assistant", "A", use("r1", "Read", { file_path: "/work/shop/cart/Cart.tsx" }), use("r2", "Read", { file_path: "/work/shop/cart/Sum.tsx" })),
    line("assistant", "B", use("b1", "Read", { file_path: "/work/shop/copy.ts" })),
    line("user", "A", result("r1", "…"), result("r2", [{ type: "text", text: "…" }])),
    line("assistant", "A", use("w1", "Write", { file_path: "/work/shop/cart/Field.tsx", content: "a\nb\n" })),
    line("user", "A", result("w1", "ok")),
    line("assistant", "A", use("t1", "Bash", { command: "pnpm test cart" })),
    line("user", "A", result("t1", "Exit code 1\n × 빈 코드는 요청을 보내지 않는다\nAssertionError: expected 0 calls, received 1", true)),
    line("assistant", "A", text("비어 있으면 막을게요."), use("e1", "Edit", { file_path: "/work/shop/cart/Field.tsx", old_string: "a\nb", new_string: "a\nc\nd" })),
  ];
  const SHOP = [{ path: "/work/shop", label: "" }];
  const see = (phase: "working" | "done" = "working") => taskOf(node(phase), { steps: new ClaudeLead(log, SHOP).of("cart"), lead: "claude" });
  const brief = (task: TaskNow) => task.views[0]!.steps!.map((step) => ("said" in step ? step.said[0]!.runs[0]!.text : [step.did.verb, step.did.what, step.did.state, step.did.added, step.did.removed].join(" ")));

  it("tells the steps of this task in order, without those of other tasks or the lead", () => {
    writeFileSync(log, written().join(""));
    const task = see();
    expect(brief(task)).toEqual([
      "쿠폰 칸을 결제 금액 위에 둘게요.", "Read 2 files done 0 0", "Wrote cart/Field.tsx done 2 0", "Ran pnpm test cart failed 0 0", "비어 있으면 막을게요.", "Editing cart/Field.tsx open 2 1",
    ]);
    const steps = task.views[0]!.steps!.flatMap((step) => ("did" in step ? [step.did] : []));
    expect(steps.filter((step) => step.open).map((step) => step.what)).toEqual(["pnpm test cart", "cart/Field.tsx"]);
    expect(steps[2]!.lines).toContainEqual({ text: "AssertionError: expected 0 calls, received 1", look: "error" });
    expect(steps[3]!.lines).toEqual([{ text: "b", look: "removed" }, { text: "c", look: "added" }, { text: "d", look: "added" }]);
    // 아직 끝나지 않은 고치기는 바뀐 파일로 세지 않는다.
    expect(task.files).toEqual([{ path: "cart/Field.tsx", added: 2, removed: 0 }]);
    expect(task.views[1]!.log).toContainEqual({ text: "› Ran pnpm test cart", look: "head" });
  });

  it("writes what the app reads", async () => {
    // src/features/task/wire.rs의 테스트가 이 파일을 읽는다.
    writeFileSync(log, written().join(""));
    await expect(JSON.stringify({ task: see() }, null, 1) + "\n").toMatchFileSnapshot("task.fixture.json");
  });

  it("keeps which files each task changed, by path, through a second try", () => {
    const activity = new ClaudeLead(log, [{ path: "/work/shop", label: "shop" }]);
    writeFileSync(log, written().join("") + [
      line("assistant", "B", use("b2", "Edit", { file_path: "/work/shop/copy.ts", old_string: "a", new_string: "b" }), use("b3", "Edit", { file_path: "/work/shop/no.ts", old_string: "a", new_string: "b" })),
      line("user", "B", result("b2", "ok"), result("b3", "String to replace not found", true)),
      // 서브에이전트가 또 나눠 맡긴 일도 이 태스크의 일이다.
      line("assistant", "B", use("C", "Agent", { prompt: "help" })),
      line("assistant", "C", use("c1", "Write", { file_path: "/work/shop/cart/Field.tsx", content: "" })),
      line("user", "C", result("c1", "ok")),
      line("assistant", null, hand("A2", "cart")),
    ].join(""));
    const files = () => Object.fromEntries([...activity.wrote()].map(([task, paths]) => [task, [...paths]]));
    expect(files()).toEqual({ cart: ["/work/shop/cart/Field.tsx"], copy: ["/work/shop/copy.ts", "/work/shop/cart/Field.tsx"] });
    expect(activity.of("cart")).toEqual([]);
    const codeOf = (at: string) => (at.endsWith("copy.ts") ? "copy.ts" : undefined);
    expect(taskOf({ ...node("done"), id: "copy" }, { steps: activity.of("copy"), codeOf }).files).toEqual([
      { path: "shop/copy.ts", added: 1, removed: 1, code: "copy.ts" }, { path: "shop/cart/Field.tsx", added: 0, removed: 0 },
    ]);
  });

  it("lists what a command wrote only when that file did change", () => {
    const run = (id: string, command: string) => line("assistant", "A", use(id, "Bash", { command })) + line("user", "A", result(id, ""));
    writeFileSync(log, `${JSON.stringify({ type: "system", subtype: "init", cwd: "/work/shop" })}\n` + line("assistant", null, hand("A", "cart")) + run("r", "cat > cart/a.ts <<'EOF'\nx\nEOF\ntouch same.ts"));
    const codeOf = (at: string) => (at === "/work/shop/cart/a.ts" ? "cart/a.ts" : undefined);
    expect(taskOf(node("done"), { steps: new ClaudeLead(log, SHOP).of("cart"), codeOf }).files).toEqual([{ path: "cart/a.ts", added: 0, removed: 0, code: "cart/a.ts" }]);
  });

  it("reads on as the lead writes, and starts over when the task is handed out again", () => {
    const activity = new ClaudeLead(log, SHOP);
    expect(activity.of("cart")).toBeUndefined();
    const [first, ...rest] = written();
    writeFileSync(log, first! + rest[1]!.slice(0, 40));
    expect(activity.of("cart")).toEqual([]);
    appendFileSync(log, rest[1]!.slice(40));
    expect(activity.of("cart")).toHaveLength(1);
    appendFileSync(log, line("assistant", null, hand("A2", "cart")) + line("assistant", "A2", text("다시 봅니다.")) + line("assistant", "A", text("늦게 온 말")));
    expect(activity.of("cart")!.map((step) => step.kind === "said" && step.text)).toContain("다시 봅니다.");
  });

  it("says why a tool failed without the marks around it", () => {
    writeFileSync(log, line("assistant", null, hand("A", "cart")) + line("assistant", "A", use("e", "Edit", { file_path: "/work/shop/a.ts", old_string: "a", new_string: "b" })) + line("user", "A", result("e", "<tool_use_error>File has not been read yet.</tool_use_error>", true)));
    expect(new ClaudeLead(log, SHOP).of("cart")).toMatchObject([{ state: "failed", output: "File has not been read yet." }]);
  });

  it("goes on with the next task when the subagent takes one itself", () => {
    const next = (id: string, command: string) => line("assistant", "A", use(id, "Bash", { command })) + line("user", "A", result(id, 'cart done. Your next step is pay.\n\nYou are running one step ("pay": 결제) of a task graph managed by msh (mshr).'));
    writeFileSync(log, line("assistant", null, hand("A", "cart")) + line("assistant", "A", text("장바구니")) + next("c", "cat .mshr/notes.txt") + line("assistant", "A", text("아직 장바구니")));
    const activity = new ClaudeLead(log, SHOP);
    const said = (task: string) => activity.of(task)?.flatMap((step) => (step.kind === "said" ? [step.text] : []));
    expect(said("cart")).toEqual(["장바구니", "아직 장바구니"]);
    appendFileSync(log, next("d", 'msh -C /work/shop -g main done cart --claim 0123abcd --summary "끝" --next') + line("assistant", "A", text("결제")));
    expect(said("pay")).toEqual(["결제"]);
    appendFileSync(log, line("assistant", "A", use("w", "Write", { file_path: "/work/shop/pay.ts", content: "a" })) + line("user", "A", result("w", "ok")));
    expect([...activity.wrote()].map(([task, files]) => [task, [...files]])).toEqual([["cart", []], ["pay", ["/work/shop/pay.ts"]]]);
    expect(said("cart")).toEqual(["장바구니", "아직 장바구니"]);
  });

  it("counts what a subagent's own subagent does as this task's work", () => {
    writeFileSync(log, line("assistant", null, hand("A", "cart")) + line("assistant", "A", use("N", "Agent", { description: "찾아보기", prompt: "찾아 줘" })) + line("assistant", "N", use("g", "Grep", { pattern: "coupon" })));
    expect(brief(see())).toEqual(["Using Agent 찾아보기 open 0 0", "Searching coupon open 0 0"]);
  });

  it("names the repository when the work has several, and mshr's own records as in a repository", () => {
    const read = (id: string, path: string) => use(id, "Write", { file_path: path, content: "" });
    writeFileSync(log, line("assistant", null, hand("A", "cart")) + line("assistant", "A", read("1", "/work/api/src/a.ts"), read("2", "/work/web/src/a.ts"), read("3", "/state/works/w/runs/cart/note.md"), read("4", "/work/api-docs/a.md")));
    const folders = [{ path: "/work/api", label: "api" }, { path: "/work/web", label: "web" }, { path: "/state/works/w", label: ".mshr" }];
    expect(new ClaudeLead(log, folders).of("cart")!.map((step) => step.kind === "did" && step.what)).toEqual(["api/src/a.ts", "web/src/a.ts", ".mshr/runs/cart/note.md", "/work/api-docs/a.md"]);
  });

  it("does not leave a finished task looking busy, and hides how it reported to mshr", () => {
    const secret = "msh done cart --claim 0123abcd --summary 끝";
    writeFileSync(log, written().join("") + line("assistant", "A", use("d", "Bash", { command: secret })));
    const task = see("done");
    expect(brief(task).at(-1)).toBe("Edited cart/Field.tsx done 2 1");
    expect(JSON.stringify(task)).not.toContain("0123abcd");
  });

  it("says why there is nothing to show", () => {
    const note = (source: Parameters<typeof taskOf>[1]) => taskOf(node("working"), source).views[0]!.note;
    expect(note({})).toContain("only for work you start in this app");
    expect(note({ lead: "codex" })).toContain("Codex");
    expect(note({ lead: "claude" })).toContain("may have done it itself");
  });
});

describe("the line on the card of a running task", () => {
  const did = (how: Did["how"], what: string, more: Partial<Did> = {}): Did => ({ kind: "did", call: what, how, what, state: "open", ...more });
  const line = (...steps: Step[]) => doingNow(node("working"), { steps });

  it("says the last thing the agent did or said, short enough for a card", () => {
    expect(line({ kind: "said", text: "**쿠폰 칸**부터\n볼게요." })).toBe("쿠폰 칸부터 볼게요.");
    expect(line(did("read", "src/cart/Cart.tsx"))).toBe("Reading Cart.tsx");
    expect(line(did("read", "a.ts", { state: "done" }), did("read", "b.ts", { state: "done" }))).toBe("Read 2 files");
    expect(line(did("edit", "src/cart/Cart.tsx", { change: [["a", "b"]] }))).toBe("Editing Cart.tsx");
    expect(line(did("run", "cd /work/shop && pnpm test cart"))).toBe("Running pnpm test cart");
    expect(line(did("run", "# 준비\ncd /work/shop\nset -e\n\npnpm build\npnpm test"))).toBe("Running pnpm build …");
    expect(line(did("run", "cd /work/shop\npnpm test\n"))).toBe("Running pnpm test");
    expect(line(did("run", "cd /work/shop"))).toBe("Running cd /work/shop");
    // 막힌 것은 한 것처럼 적지 않는다. 실패한 명령은 돌기는 했다.
    expect(line(did("run", "node --test", { state: "failed", refused: true }))).toBe("Could not run node --test");
    expect(line(did("run", "pnpm test", { state: "failed" }))).toBe("Ran pnpm test");
    expect(line(did("edit", "src/cart/Cart.tsx", { state: "failed", change: [["a", "b"]] }))).toBe("Could not edit Cart.tsx");
    // 결과를 적는 명령은 하는 일이 아니다.
    expect(line(did("run", "pnpm test", { state: "done" }), did("run", "msh done cart --claim …"))).toBe("Ran pnpm test");
    expect(line()).toBeUndefined();
  });

  it("says the last line a command printed, and nothing once it is over", () => {
    writeFileSync(log, "building\n\x1b[32m[3/9] web\x1b[39m\n\n");
    expect(doingNow(command("working"), { log })).toBe("[3/9] web");
    expect(doingNow(command("working"), {})).toBeUndefined();
    expect(doingNow(command("done"), { log })).toBeUndefined();
  });
});

it("finds the lines that changed", () => {
  const brief = (old: string, now: string) => changedLines(old, now).map(({ text, look }) => `${look === "added" ? "+" : "-"}${text}`);
  expect(brief("a\nb\nc\nd", "a\nB\nc\nD\nd")).toEqual(["-b", "+B", "+D"]);
  expect(brief("", "a\n")).toEqual(["+a"]);
  expect(brief("a", "a")).toEqual([]);
});
