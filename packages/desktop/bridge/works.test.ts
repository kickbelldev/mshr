import { describe, expect, it } from "vitest";
import type { RunItem } from "../../ui/src/contract.js";
import type { Lead } from "./requests.js";
import { keyOf, placeOf, stalled, worksOf } from "./works.js";

const NOW = Date.parse("2026-12-29T10:00:00Z");
const run = (graph: string, extra: Partial<RunItem> = {}): RunItem => ({
  cwd: "/dev/shop", graph, planId: "p1", title: "쿠폰", startedAt: "2026-12-29T09:00:00Z", updatedAt: "2026-12-29T09:58:00Z", state: "working", done: 1, total: 4, ...extra,
});
const lead = (name: string, extra: Partial<Lead> = {}): Lead => ({ name, cwd: "/dev/shop", agent: "claude", text: "쿠폰을 붙여 줘", at: NOW - 60_000, state: "working", talk: [], ...extra });
const shown = (runs: RunItem[], leads: Lead[] = []) => worksOf(runs, leads, NOW).map(({ title, works }) => [title, works.map((w) => w.title)]);

describe("worksOf", () => {
  it("lists a request before it has a plan, then as the run it became", () => {
    const [group] = worksOf([], [lead("ask-1")], NOW);
    expect(group).toMatchObject({ title: "In progress", works: [{ title: "쿠폰을 붙여 줘", detail: "Planning…", meta: "shop", key: keyOf({ cwd: "/dev/shop", graph: "ask-1" }) }] });
    expect(worksOf([run("ask-1")], [lead("ask-1")], NOW)).toMatchObject([{ works: [{ title: "쿠폰", meta: "shop · 1 / 4" }] }]);
  });

  it("puts what needs the user first and what ended last", () => {
    const runs = [run("a", { title: "끝난 일", state: "done", done: 4 }), run("b", { title: "도는 일" }), run("c", { title: "묻는 일", state: "user" })];
    expect(shown(runs)).toEqual([["Needs you", ["묻는 일"]], ["In progress", ["도는 일"]], ["Finished", ["끝난 일"]]]);
  });

  it("asks for the user when the lead died with work left", () => {
    expect(worksOf([run("ask-1")], [lead("ask-1", { state: "stopped" })], NOW)).toMatchObject([
      { title: "Needs you", works: [{ detail: "The lead agent stopped before finishing" }] },
    ]);
  });

  it("shows the lead's report once the work is done", () => {
    const [group] = worksOf([run("ask-1", { state: "done", done: 4, detail: "테스트 통과" })], [lead("ask-1", { state: "done", said: "쿠폰을\n붙였습니다." })], NOW);
    expect(group!.works[0]!.detail).toBe("쿠폰을 붙였습니다.");
  });

  it("keeps a past run apart from the graph's current one", () => {
    const past = run("ask-1", { past: true, planId: "p0", state: "stopped", title: "예전 계획" });
    const works = worksOf([run("ask-1"), past], [lead("ask-1")], NOW).flatMap((g) => g.works);
    expect(works.map((w) => placeOf(w.key))).toEqual([{ cwd: "/dev/shop", graph: "ask-1" }, { cwd: "/dev/shop", graph: "ask-1", plan: "p0" }]);
  });
});

describe("stalled", () => {
  it("is false while something can still move the work forward", () => {
    expect(stalled(lead("a"), run("a"))).toBe(false);
    expect(stalled(lead("a", { state: "done" }), run("a", { state: "user" }))).toBe(false);
    // 리드가 할 말을 마친 뒤에도 명령 작업은 계속 돈다.
    expect(stalled(lead("a", { state: "done" }), run("a"))).toBe(false);
  });
  it("is true when only the lead could continue and it is gone", () => {
    expect(stalled(lead("a", { state: "done" }), run("a", { state: "waiting" }))).toBe(true);
    expect(stalled(lead("a", { state: "failed" }), run("a"))).toBe(true);
    expect(stalled(lead("a", { state: "stopped" }))).toBe(true);
  });
});
