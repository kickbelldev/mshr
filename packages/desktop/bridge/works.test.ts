import { describe, expect, it } from "vitest";
import type { RunItem } from "../../ui/src/contract.js";
import type { Lead } from "./requests.js";
import { haltOf, keyOf, placeOf, trackOf, worksOf } from "./works.js";

const NOW = Date.parse("2026-12-29T10:00:00Z");
const run = (graph: string, extra: Partial<RunItem> = {}): RunItem => ({
  cwd: "/dev/shop", graph, planId: "p1", title: "쿠폰", startedAt: "2026-12-29T09:00:00Z", updatedAt: "2026-12-29T09:58:00Z", state: "working", done: 1, total: 4, stages: [["done"], ["working", "pending"], ["pending"]], ...extra,
});
const lead = (name: string, extra: Partial<Lead> = {}): Lead => ({ name, cwd: "/dev/shop", agent: "claude", text: "쿠폰을 붙여 줘", at: NOW - 60_000, state: "working", talk: [], ...extra });
const shown = (runs: RunItem[], leads: Lead[] = []) => worksOf(runs, leads, NOW).map(({ title, works }) => [title, works.map((w) => w.title)]);

describe("worksOf", () => {
  it("lists a request before it has a plan, then as the run it became", () => {
    const [group] = worksOf([], [lead("ask-1")], NOW);
    expect(group).toMatchObject({ title: "In progress", works: [{ title: "쿠폰을 붙여 줘", detail: "Planning…", project: "shop", track: [], key: keyOf({ cwd: "/dev/shop", graph: "ask-1" }) }] });
    expect(worksOf([run("ask-1")], [lead("ask-1")], NOW)).toMatchObject([{ works: [{ title: "쿠폰", project: "shop", track: [["done"], ["working", "pending"], ["pending"]] }] }]);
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

describe("haltOf", () => {
  const planned = run("a", { state: "waiting", done: 0, stages: [["lead"], ["pending"]] });
  it("is nothing while something can still move the work forward", () => {
    expect(haltOf(lead("a"), run("a"))).toBeUndefined();
    expect(haltOf(lead("a", { state: "done" }), run("a", { state: "user" }))).toBeUndefined();
    // 리드가 할 말을 마친 뒤에도 명령 작업은 계속 돈다.
    expect(haltOf(lead("a", { state: "done" }), run("a"))).toBeUndefined();
  });
  it("is stalled when only the lead could continue and it is gone", () => {
    expect(haltOf(lead("a", { state: "done" }), planned)).toBe("stalled");
    expect(haltOf(lead("a", { state: "failed" }), run("a"))).toBe("stalled");
    expect(haltOf(lead("a", { state: "stopped" }))).toBe("stalled");
  });
  it("waits for the user to read a new skill", () => {
    const made = lead("a", { state: "done", makes: "skill" });
    expect(haltOf(made, undefined, "draft:1")).toBe("draft");
    expect(haltOf({ ...made, state: "working" }, undefined, "draft:1")).toBeUndefined();
    expect(worksOf([], [made], NOW, () => "draft:1")).toMatchObject([{ title: "Needs you", works: [{ tone: "user", detail: "Read the new skill, then save it" }] }]);
  });
  it("is a review until the user starts the plan, and only while nothing has run", () => {
    expect(haltOf(lead("a", { state: "done", review: true }), planned)).toBe("review");
    expect(haltOf(lead("a", { state: "working", review: true }), planned)).toBeUndefined();
    expect(haltOf(lead("a", { state: "done", review: true }), run("a", { state: "waiting" }))).toBe("stalled");
    expect(worksOf([planned], [lead("a", { state: "done", review: true })], NOW)).toMatchObject([{ title: "Needs you", works: [{ tone: "user", detail: "Look over the plan, then start it" }] }]);
  });
});

it("trackOf keeps three bars a stage and never hides what needs attention", () => {
  expect(trackOf([["done"], ["done", "working", "pending"]])).toEqual([["done"], ["done", "working", "pending"]]);
  expect(trackOf([[...Array(9).fill("done"), "user"]])).toEqual([["user", "done", "done"]]);
  expect(trackOf([["done", "done", "pending", "working", "failed", "user"]])).toEqual([["user", "failed", "working"]]);
});
