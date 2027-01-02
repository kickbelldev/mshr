import { describe, expect, it } from "vitest";

import type { MapData, MapMessage, MapNode } from "@mshr/core";
import type { LeadHere, Look, Scene } from "./scene.js";
import { sceneOf } from "./scene.js";

const node = (id: string, phase: MapNode["phase"], extra: Partial<MapNode> = {}): MapNode => {
  const status = { done: "succeeded", failed: "failed", working: "running", pending: "pending" }[phase as string] ?? "waiting";
  const ran = phase === "done" || phase === "failed" || phase === "working";
  return {
    id, kind: "agent", text: `${id} 하기`, title: id, needs: [], origin: 0, phase, status,
    segments: ran ? [{ kind: extra.kind === "run" ? "run" : "work", start: 1, ...(phase === "working" ? {} : { end: 5 }), status, by: "claude-code", client: "claude-code" } as MapNode["segments"][number]] : [],
    ...extra,
  };
};
const question = (from: string, extra: Partial<MapMessage> = {}): MapMessage => ({
  id: `q-${from}`, t: 6, from: { kind: "agent", node: from }, to: [{ kind: "user" }], waitingOn: { kind: "user" }, waits: from,
  text: "몇 개씩 보여 줄까요?", options: ["20개", "50개"], recommend: 1, ...extra,
} as MapMessage);
const map = (nodes: MapNode[], extra: Partial<MapData> = {}): MapData => ({
  title: "검색 고치기", source: "mshr.yaml", planId: "p1", startedAt: "2026-12-01T00:00:00Z", duration: 9, nodes, patches: [], pace: "live", ...extra,
} as MapData);
const look = (extra: Partial<Look> = {}): Look => ({ width: 1100, picked: null, unfolded: {}, heights: {}, ...extra });
const lead = (extra: Partial<LeadHere> = {}): LeadHere => ({
  id: "20261201000000-ab12", folders: ["/work/shop"], agent: "claude", text: "검색을 고쳐 줘", at: 0, state: "working",
  talk: () => [{ mine: true, text: "검색을 고쳐 줘" }], ...extra,
} as LeadHere);
const at = { cwd: "/work/shop", live: true };
const cards = (scene: Scene) => Object.fromEntries(scene.map!.cells.flatMap((c) => (c.item ? [[c.item.id, { ...c.item, ask: c.ask, big: c.big, width: c.width, height: c.height }]] : [])));

const working = [
  node("살피기", "done", { summary: "이름만 찾습니다.\n설명은 찾지 않습니다." }), node("색인", "working", { needs: ["살피기"] }), node("화면", "working", { needs: ["살피기"] }),
  node("테스트", "pending", { kind: "run", text: "pnpm test", needs: ["색인", "화면"] }),
];

describe("sceneOf", () => {
  it("says on each card what matters in that state", () => {
    const scene = sceneOf(map(working), at, look(), lead({ said: "**계속** 하고 있습니다." }), { id: "p1", name: "가게" });
    expect(scene).toMatchObject({ title: "검색 고치기", home: { id: "p1", name: "가게" }, caption: "1 / 4 completed", request: { line: "계속 하고 있습니다.", action: "stop" } });
    expect(cards(scene)).toMatchObject({ 살피기: { big: undefined }, 색인: { big: true, about: "8.0s" }, 테스트: { big: undefined, ask: undefined } });
    expect(scene.map!.edges.map((e) => e.tone).sort()).toEqual(["live", "live", "next", "next"]);
  });

  it("gives room only to what runs or failed, and more when the title or the reason is long", () => {
    const long = "아주 긴 이름의 태스크라서 한 줄에 다 들어가지 않는 것";
    const height = (n: MapNode, extra: Partial<LeadHere> = {}) => Object.values(cards(sceneOf(map([n]), at, look(), lead(extra))))[0]!.height;
    const [done, todo, runs, failed] = [node("가", "done"), node("가", "pending"), node("가", "working"), node("가", "failed", { summary: "짧다" })].map((n) => height(n));
    expect([done, done! < runs!, failed]).toEqual([todo, true, runs]);
    expect(height(node("가", "failed", { summary: long }))).toBeGreaterThan(failed!);
    expect(height(node(long, "done"))).toBeGreaterThan(done!);
    expect(height(node("가", "pending"), { halt: "review", state: "done" })).toBe(todo);
  });

  it("opens the card that asks the user, at the height the app measured", () => {
    const asked = map(working, { messages: [question("화면")] });
    const [before, after] = [look(), look({ heights: { "q-화면": 333 } })].map((l) => cards(sceneOf(asked, at, l)).화면!);
    expect(before).toMatchObject({ ask: "q-화면", tone: "user", note: "needs you" });
    expect(after!.height).toBe(333);
    expect(after!.width).toBeGreaterThan(cards(sceneOf(map(working), at, look())).화면!.width);
  });

  it("says where the work's changes are, and offers to apply them only once the agents rest", () => {
    const own = { trees: [{ repo: "/work/shop", path: "/works/1/trees/shop", synced: "a" }] };
    const seen = (extra: Partial<LeadHere>) => {
      const { caption, request } = sceneOf(map([node("색인", "done")]), at, look(), lead({ ...own, state: "done", ready: true, ...extra }));
      return [caption.split(" · ")[1], request!.take];
    };
    expect(seen({ state: "working", ready: false, where: { at: "copy" } })).toEqual(["In a worktree", undefined]);
    expect(seen({})).toEqual([undefined, undefined]);
    expect(seen({ where: { at: "copy" } })).toEqual(["Not in your folder yet", {}]);
    expect(seen({ where: { at: "copy" }, clashes: ["a.ts", "b.ts"] })[1]).toEqual({ clash: "You also changed a.ts and 1 more in your folder, so nothing was applied." });
    expect(seen({ where: { at: "folder" } })).toEqual(["In your folder", undefined]);
    expect(seen({ where: { at: "branch", name: "mshr/search" } })).toEqual(["On branch mshr/search", undefined]);
    expect(seen({ trees: undefined })).toEqual([undefined, undefined]);
  });

  it("brings the whole report and what was checked together once everything is done", () => {
    const nodes = [node("고치기", "done"), ...["준비", "린트", "타입", "테스트"].map((id) => node(id, "done", { kind: "run" }))];
    const report = (extra: Partial<LeadHere>) => sceneOf(map(nodes), at, look(), lead({ state: "done", run: "done", said: "고쳤습니다.\n\n시간대는 남았습니다.", ...extra })).request!.report;
    expect(report({})).toMatchObject({ text: [{ kind: "text" }, { kind: "text" }], checks: [{ id: "린트" }, { id: "타입" }, { id: "테스트" }] });
    for (const extra of [{ state: "working" }, { run: "failed" }, { halt: "review" }, { said: undefined }] as Partial<LeadHere>[]) expect(report(extra)).toBeUndefined();
  });

  it("offers to mend what failed once the lead rests, before anything else", () => {
    const failed = map([node("검사", "failed", { kind: "run", summary: "exit 1\nError: 3 != 4\nat a.js:1" }), node("린트", "failed", { optional: true })], { pace: "stop" });
    const request = (extra: Partial<LeadHere>) => sceneOf(failed, at, look(), lead({ run: "failed", said: "멈췄습니다.", ...extra })).request!;
    expect(request({ state: "done" })).toMatchObject({ action: "mend", broken: ["검사"], fix: true, line: "검사: Error: 3 != 4", doing: "검사: Error: 3 != 4" });
    expect(request({ state: "stopped" })).toMatchObject({ action: "mend", broken: ["검사"] });
    expect(request({ state: "working" })).toMatchObject({ action: "stop", line: "멈췄습니다." });
    expect(request({ state: "failed" }).action).toBe("resume");
    // 리드가 다시 일하는 동안에는 끝났다고 하지 않는다.
    const caption = (state: "done" | "working") => sceneOf(failed, at, look(), lead({ run: "failed", state })).caption;
    expect([caption("done"), caption("working")]).toEqual(["Finished with failures · 0 / 2 completed", "0 / 2 completed"]);
  });

  it("can be stopped while anything runs, even after the lead has ended", () => {
    const stops = (nodes: MapNode[], extra: Partial<LeadHere>) => sceneOf(map(nodes), at, look(), lead(extra)).request!.stops;
    expect([stops([], {}), stops(working, { state: "done" }), stops(working, { state: "failed" })]).toEqual([true, true, true]);
    // 맡아 둔 태스크는 리드와 함께 멈췄다.
    expect(stops([node("색인", "working", { status: "claimed" }), node("화면", "done")], { state: "stopped" })).toBe(false);
  });

  it("lets the user stop what runs and run again what ended, one task at a time", () => {
    const acts = (n: MapNode, extra: Partial<LeadHere> = {}, data: Partial<MapData> = {}) =>
      Object.entries(sceneOf(map([n], data), at, look({ picked: { id: n.id, origin: 0 } as Look["picked"] }), lead(extra)).map!.detail!.acts).flatMap(([act, can]) => (can ? [act] : []));
    const claimed = node("가", "working", { status: "claimed" });
    expect([acts(node("가", "working"), { state: "done" }), acts(claimed), acts(claimed, { state: "stopped" })]).toEqual([["stop"], ["stop"], []]);
    expect([acts(node("가", "done")), acts(node("가", "done", { status: "cached" })), acts(node("가", "pending"))]).toEqual([["again"], ["again"], []]);
    expect(acts(node("가", "done", { kind: "approval" }))).toEqual([]);
    expect(acts(node("가", "done"), {}, { past: true })).toEqual([]);
    expect([acts(node("가", "failed")), acts(node("가", "failed"), { limit: 5, spent: 5, capped: { waits: false } }), acts(node("가", "failed", { stopped: "user" }))]).toEqual([["again", "fix"], ["fix"], ["again"]]);
  });

  it("says who stopped a task instead of what msh told the lead, and offers only to run it again", () => {
    const task = node("검사", "failed", { stopped: "user", summary: "stopped by the user" });
    // 멈춘 구간은 실패가 아니라 중단으로 닫힌다.
    const stopped = map([{ ...task, segments: task.segments.map((s) => ({ ...s, status: "stopped" })) }], { pace: "stop" });
    const scene = sceneOf(stopped, at, look({ picked: { id: "검사", origin: 0 } as Look["picked"] }), lead({ state: "done", run: "failed" }));
    expect(scene.map!.detail).toMatchObject({ row: { mark: { label: "Agent · Claude Code" } }, status: "Stopped after 4.0s", top: [{ blocks: [{ runs: [{ text: "You stopped this task." }] }] }] });
    expect(scene.request).toMatchObject({ action: "mend", broken: ["검사"], line: "검사: You stopped this task." });
    expect(scene.request!.fix).toBeUndefined();
  });

  it("shows what the work may cost, and asks to raise the limit once it is reached", () => {
    const scene = (extra: Partial<LeadHere>) => sceneOf(map(working), at, look(), lead({ limit: 5, spent: 3.2, ...extra }));
    expect(scene({}).caption).toBe("1 / 4 completed · Cost limit $5");
    expect(scene({ state: "done" }).caption).toBe("1 / 4 completed · $3.20 of $5 used");
    expect(scene({ state: "stopped", halt: "capped", spent: 5.1, capped: { waits: false } })).toMatchObject({ request: { action: "raise", raises: [10, 20, 50], line: "Reached the cost limit of $5" } });
  });

  it("shows a plan the user has not agreed to as untouched", () => {
    const plan = map([node("살피기", "lead"), node("색인", "pending", { needs: ["살피기"] })]);
    const scene = sceneOf(plan, at, look(), lead({ state: "done", review: true, halt: "review" }));
    expect(scene).toMatchObject({ caption: "2 tasks, not started", request: { action: "begin", line: "Split into 2 tasks. Nothing has changed yet." }, map: { draft: true, stats: [] } });
    expect(Object.values(cards(scene)).map((c) => c.look)).toEqual(["pending", "pending"]);
  });

  it("offers to go on with work from outside the app, and asks first while it still runs there", () => {
    const join = (data: MapData, l?: LeadHere) => sceneOf(data, at, look(), l).join;
    const key = "/work/shop\0";
    expect(join(map(working, { state: "stopped" }))).toEqual({ key });
    const claimed = working.map((n) => ({ ...n, segments: n.segments.map((s) => ({ ...s, client: "claude-code" })) }));
    expect(join(map(claimed, { state: "working" }))).toMatchObject({ key, held: { mark: { label: "Claude Code" }, line: "Running outside this app: 색인, 화면" } });
    expect([join(map(working, { past: true })), join(map(working), lead())]).toEqual([undefined, undefined]);
  });

  it("has only the request before there is a plan", () => {
    const scene = sceneOf(null, at, look(), lead());
    expect(scene).toMatchObject({ title: "검색을 고쳐 줘", caption: "", request: { line: "Working on it", action: "stop" } });
    expect(scene.map).toBeUndefined();
    expect(sceneOf(null, at, look(), lead({ review: true })).request).toMatchObject({ line: "Planning the work" });
    expect(sceneOf(null, at, look(), lead({ state: "failed", said: "Not logged in" }))).toMatchObject({ request: { line: "Stopped with an error", action: "resume", failed: true } });
  });

  it("shows the answer itself when the lead answered without a plan", () => {
    const { request } = sceneOf(null, at, look(), lead({ state: "done", said: "쿠폰은 `usable`이 확인해요.\n\n기한만 봐요." }));
    expect(request).toMatchObject({ line: "쿠폰은 usable이 확인해요. 기한만 봐요.", failed: false });
    expect([request!.doing, request!.action, request!.report]).toEqual([undefined, undefined, undefined]);
  });

  it("asks before an agent uses a connected tool, on the task that wants it or, before there is a map, with the request", () => {
    const asking = [{ id: "t1", tool: "mcp__claude_ai_Gmail__send_message", input: { to: "a@b.c", cc: ["d@e.f"] }, at: 1, node: "색인" }, { id: "t2", tool: "mcp__jira__create", input: {}, at: 2 }];
    const scene = sceneOf(map(working), at, look(), lead({ asking, halt: "tool" }), { id: "p1", name: "가게" });
    expect(cards(scene)).toMatchObject({ 색인: { ask: "t1", tone: "user", note: "needs you", big: undefined }, 화면: { ask: undefined, big: true } });
    // 나머지는 계속 돌 수 있으므로 이어서 하라고 하지 않는다.
    expect(scene.request).toMatchObject({ action: "stop" });
    expect(scene.request!.asks).toBeUndefined();
    expect(scene.map!.asks).toMatchObject([
      { key: "t1", kind: "tool", id: "색인", who: { name: "색인" }, tool: { service: "Gmail", name: "send_message", given: [{ name: "to", value: "a@b.c" }, { name: "cc", value: '[\n "d@e.f"\n]' }], lasting: true } },
      { key: "t2", kind: "tool", who: { name: "Claude" }, tool: { service: "Jira", given: [] } },
    ]);
    const early = sceneOf(null, at, look(), lead({ asking: asking.slice(1), halt: "tool", state: "done" })).request!;
    expect(early).toMatchObject({ asks: [{ key: "t2", tool: { lasting: false } }], action: undefined });
  });

  it("says so when it leaves out some of what the tool is given", () => {
    const input = Object.fromEntries(Array.from({ length: 32 }, (_, i) => [`k${i}`, i ? i : "가".repeat(4100)]));
    const { given } = sceneOf(null, at, look(), lead({ asking: [{ id: "t", tool: "mcp__a__b", input, at: 1 }] })).request!.asks![0]!.tool!;
    expect([given.length, given[0]!.value.slice(-24), given[1], given[30]]).toEqual([31, "가… 100 more characters".padStart(24, "가"), { name: "k1", value: "1" }, { name: "…", value: "2 more values are not shown" }]);
  });

  it("tells how the picked task is going first, and folds its instructions and neighbors below", () => {
    const failed = map([
      node("살피기", "done"), node("검사", "failed", { kind: "run", text: "pnpm test", needs: ["살피기"], summary: "exit 1\nAssertionError: 1 != 2" }), node("출시", "blocked", { needs: ["검사"] }), node("문구", "working", { needs: ["살피기"] }),
    ]);
    const detail = (id: string, by?: LeadHere) => sceneOf(failed, at, look({ picked: { id, origin: 0 } as Look["picked"] }), by).map!.detail!;
    const folds = (id: string) => Object.fromEntries(detail(id).folds.map((fold) => [fold.title, fold.hint]));
    expect(detail("검사", lead())).toMatchObject({ status: "Failed after 4.0s", top: [], acts: { stop: false, again: true, fix: true } });
    expect(folds("검사")).toMatchObject({ Command: "pnpm test", "Waiting on this": "출시", "Before this": "살피기" });
    // 이 앱에서 맡긴 일이 아니면 시킬 리드가 없다.
    expect(detail("검사").acts).toEqual({ stop: false, again: false, fix: false });
    expect(detail("문구")).toMatchObject({ status: "Claude Code working for 8.0s", top: [] });
    // 아직 시작하지 않은 태스크는 할 일이 곧 내용이다.
    expect(detail("출시").top).toMatchObject([{ blocks: [{ runs: [{ text: "출시 하기" }] }] }]);
    expect(folds("출시")).toMatchObject({ "Blocked by": "검사" });
  });

  it("says with an approval which files changed since the last question, and which were not checked as they are", () => {
    const ask = (extra: Partial<MapNode>) => sceneOf(map([node("승인", "user", { kind: "approval", ask: "a1", ...extra })]), at, look(), lead()).map!.asks[0]!.context;
    expect(ask({})).toEqual([]);
    const told = JSON.stringify(ask({ changed: ["a.js", "b.js"], unchecked: ["c.js"] }));
    expect(told).toContain("Changed since you were last asked: a.js, b.js");
    expect(told).toContain("Not checked as they are now: c.js");
    expect(JSON.stringify(ask({ changed: ["a.js"], during: ["준비"] }))).toContain("Changed while 준비 ran: a.js. Finished steps are not repeated.");
  });

  it("writes what the app reads", async () => {
    // 표로 묶인 작업의 물음은 카드가 없어 아래쪽 칸으로 간다. src/features/map/wire.rs의 테스트가 이 파일을 읽는다.
    const channels = ["이메일", "푸시", "문자", "앱"].flatMap((name) => [
      node(`${name} 보내기`, name === "문자" ? "working" : "done", { needs: ["살피기"] }), node(`${name} 시험`, "pending", { kind: "run", text: "pnpm test", needs: [`${name} 보내기`] }),
    ]);
    const data = map([working[0]!, ...channels, node("승인", "user", { kind: "approval", ask: "a1", needs: ["살피기"], text: "어느 것으로 보낼까요?", options: [{ value: "short", text: "**짧은** 글" }, { value: "long", text: "긴 글" }], recommend: "short" })], {
      messages: [question("문자 보내기"), { id: "m1", t: 3, from: { kind: "agent", node: "살피기" }, to: [{ kind: "lead" }], text: "`search.ts`만 봅니다." } as MapMessage],
    });
    const scene = sceneOf(data, at, look({ picked: { id: "살피기", origin: 0 } as Look["picked"] }), lead({ asking: [{ id: "t1", tool: "mcp__gmail__send_message", input: { to: "a@b.c" }, at: 1, node: "이메일 보내기" }] }), { id: "p1", name: "가게" });
    expect(scene.map!.asks.map((ask) => scene.map!.cells.some((c) => c.ask === ask.key))).toEqual([false, true, false]);
    await expect(JSON.stringify(scene, null, 1) + "\n").toMatchFileSnapshot("scene.fixture.json");
  });
});
