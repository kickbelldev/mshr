import type { Project, Work } from "@mshr/core";
import { describe, expect, it } from "vitest";
import type { RunItem } from "../../ui/src/contract.js";
import type { Lead } from "./requests.js";
import { groupsOf, haltOf, homeOf, keyOf, placeOf, trackOf, type Board } from "./works.js";

const NOW = Date.parse("2026-12-29T10:00:00Z");
const run = (graph: string, extra: Partial<RunItem> = {}): RunItem => ({
  cwd: "/dev/shop", graph, planId: "p1", title: "쿠폰", startedAt: "2026-12-29T09:00:00Z", updatedAt: "2026-12-29T09:58:00Z", state: "working", done: 1, total: 4, stages: [["done"], ["working", "pending"], ["pending"]], ...extra,
});
const work = (id: string, extra: Partial<Work> = {}): Work => ({ id, folders: ["/dev/shop"], text: "쿠폰을 붙여 줘", at: NOW - 60_000, ...extra });
const lead = (id: string, extra: Partial<Lead> = {}): Lead => ({ ...work(id), agent: "claude", state: "working", talk: [], ...extra });
const project = (id: string, folders: string[]): Project => ({ id, name: id, folders, setup: {}, at: 1, dir: "" });
const groups = (board: Partial<Board>) => groupsOf({ runs: [], leads: [], works: board.leads ?? [], projects: [], wide: new Set(), at: "", now: NOW, ...board });
const shown = (board: Partial<Board>) => groups(board).map(({ title, works }) => [title, works.map((w) => w.title)]);

describe("groupsOf", () => {
  it("lists a request before it has a plan, then as the run it became", () => {
    const [group] = groups({ leads: [lead("a")] });
    expect(group).toMatchObject({ kind: "loose", works: [{ title: "쿠폰을 붙여 줘", detail: "Planning…", place: "shop", track: [], key: keyOf({ cwd: "/dev/shop", graph: "@a" }) }] });
    expect(groups({ runs: [run("@a")], leads: [lead("a")] })).toMatchObject([{ works: [{ title: "쿠폰", track: [["done"], ["working", "pending"], ["pending"]] }] }]);
  });

  it("puts what needs the user above every project, and says where it belongs", () => {
    const projects = [project("가게", ["/dev/shop"]), project("도구", ["/dev/tool"])];
    const runs = [run("b", { title: "도는 일" }), run("c", { title: "묻는 일", state: "user", cwd: "/dev/tool" })];
    expect(shown({ runs, projects })).toEqual([["Needs you", ["묻는 일"]], ["가게", ["도는 일"]], ["도구", []]]);
    expect(groups({ runs, projects })[0]).toMatchObject({ kind: "you", works: [{ project: "도구", place: "도구" }] });
  });

  it("goes by the project written on the work, then by the folder", () => {
    const projects = [project("가게", ["/dev/shop"]), project("도구", ["/dev/tool"])];
    const runs = [run("@a", { title: "옮긴 일" }), run("", { title: "터미널에서 만든 것" }), run("", { title: "모르는 폴더", cwd: "/tmp/x" }), run("@gone", { title: "지운 프로젝트" })];
    const works = [work("a", { project: "도구" }), work("gone", { project: "지워짐" })];
    expect(shown({ runs, works, projects })).toEqual([["가게", ["터미널에서 만든 것", "지운 프로젝트"]], ["도구", ["옮긴 일"]], ["No project", ["모르는 폴더"]]]);
    expect(homeOf({ cwd: "/dev/shop", graph: "@a" }, works, projects)?.id).toBe("도구");
    // 저장소에 그대로 둔 지도도 가리키는 작업이 있으면 그쪽을 따른다.
    expect(homeOf({ cwd: "/dev/shop", graph: "" }, [work("p", { project: "도구", graph: { root: "/dev/shop", name: "" } })], projects)?.id).toBe("도구");
  });

  it("names the folder only when the project has others", () => {
    const projects = [project("가게", ["/dev/api", "/dev/web"])];
    const runs = [run("", { cwd: "/dev/web" }), run("@a", { cwd: "/dev/api" })];
    const works = [work("a", { folders: ["/dev/api", "/dev/web"] })];
    expect(groups({ runs, works, projects })[0]!.works.map((w) => w.place)).toEqual(["web", ""]);
  });

  it("calls an untitled map by its folder, once, before and after it is moved", () => {
    const board = { runs: [run("", { title: undefined })], projects: [project("도구", ["/dev/tool"])] };
    const works = [work("p", { text: "", project: "도구", graph: { root: "/dev/shop", name: "" } })];
    expect(groups(board)).toMatchObject([{ title: "도구", works: [] }, { title: "No project", works: [{ title: "shop", place: "" }] }]);
    expect(groups({ ...board, works })).toMatchObject([{ title: "도구", works: [{ title: "shop", place: "" }] }]);
  });

  it("keeps the last finished works in sight and the rest behind a click", () => {
    const runs = Array.from({ length: 8 }, (_, i) => run(`g${i}`, { title: `${i}`, state: "done", startedAt: `2026-12-2${8 - i}T09:00:00Z` }));
    const board = { runs: [...runs, run("old", { title: "도는 일", startedAt: "2026-12-01T09:00:00Z" })], projects: [project("가게", ["/dev/shop"])] };
    expect(groups(board)[0]).toMatchObject({ more: 3, wide: false });
    expect(shown(board)[0]![1]).toEqual(["0", "1", "2", "3", "4", "도는 일"]);
    expect(shown({ ...board, at: keyOf({ cwd: "/dev/shop", graph: "g6" }) })[0]![1]).toEqual(["0", "1", "2", "3", "4", "6", "도는 일"]);
    expect(groups({ ...board, wide: new Set(["가게"]) })[0]).toMatchObject({ more: 0, wide: true });
  });

  it("asks for the user when the lead died with work left", () => {
    expect(groups({ runs: [run("@a")], leads: [lead("a", { state: "stopped" })] })).toMatchObject([
      { title: "Needs you", works: [{ detail: "The lead agent stopped before finishing" }] },
    ]);
  });

  it("shows finished work as running again while the lead is back on it", () => {
    for (const state of ["done", "failed"] as const) {
      const [group] = groups({ runs: [run("@a", { state, detail: "지난 결과" })], leads: [lead("a", { said: "살펴보고 있습니다." })] });
      expect(group!.works[0]).toMatchObject({ tone: "working", detail: "Working on it" });
      expect(group!.works[0]!.call).toBeUndefined();
    }
    // 사용자의 답을 기다리는 것은 리드가 돌고 있어도 그대로다.
    expect(groups({ runs: [run("@a", { state: "user", detail: "몇 개씩?" })], leads: [lead("a")] })[0]).toMatchObject({ kind: "you", works: [{ detail: "몇 개씩?" }] });
  });

  it("shows the lead's report once the work is done", () => {
    const [group] = groups({ runs: [run("@a", { state: "done", done: 4, detail: "테스트 통과" })], leads: [lead("a", { state: "done", said: "쿠폰을\n붙였습니다." })] });
    expect(group!.works[0]!.detail).toBe("쿠폰을 붙였습니다.");
  });

  it("goes by the folder the user gave, and says when the result is not there yet", () => {
    const tree = { repo: "/dev/shop", path: "/works/a/trees/shop", synced: "t1" };
    const own = lead("a", { state: "done", said: "붙였습니다.", trees: [tree], end: { "/works/a/trees/shop": "t2" } });
    const board = { runs: [run("@a", { cwd: tree.path, state: "done" })], projects: [project("가게", ["/dev/shop"])] };
    expect(groups({ ...board, leads: [own] })).toMatchObject([{ title: "가게", works: [{ detail: "Done, not in your folder yet", place: "" }] }]);
    expect(groups({ ...board, leads: [{ ...own, trees: [{ ...tree, synced: "t2", at: 1 }] }] })).toMatchObject([{ works: [{ detail: "붙였습니다." }] }]);
  });

  it("keeps a past run apart from the graph's current one", () => {
    const past = run("@a", { past: true, planId: "p0", state: "stopped", title: "예전 계획" });
    const works = groups({ runs: [run("@a"), past], leads: [lead("a")] }).flatMap((g) => g.works);
    expect(works.map((w) => placeOf(w.key))).toEqual([{ cwd: "/dev/shop", graph: "@a" }, { cwd: "/dev/shop", graph: "@a", plan: "p0" }]);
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
    expect(groups({ leads: [made], draftOf: () => "draft:1" })).toMatchObject([{ title: "Needs you", works: [{ tone: "user", detail: "Read the new skill, then save it" }] }]);
  });
  it("is a review until the user starts the plan, and only while nothing has run", () => {
    expect(haltOf(lead("a", { state: "done", review: true }), planned)).toBe("review");
    expect(haltOf(lead("a", { state: "working", review: true }), planned)).toBeUndefined();
    expect(haltOf(lead("a", { state: "done", review: true }), run("a", { state: "waiting" }))).toBe("stalled");
    expect(groups({ runs: [{ ...planned, graph: "@a" }], leads: [lead("a", { state: "done", review: true })] })).toMatchObject([{ title: "Needs you", works: [{ tone: "user", detail: "Look over the plan, then start it" }] }]);
  });
});

it("trackOf keeps three bars a stage and never hides what needs attention", () => {
  expect(trackOf([["done"], ["done", "working", "pending"]])).toEqual([["done"], ["done", "working", "pending"]]);
  expect(trackOf([[...Array(9).fill("done"), "user"]])).toEqual([["user", "done", "done"]]);
  expect(trackOf([["done", "done", "pending", "working", "failed", "user"]])).toEqual([["user", "failed", "working"]]);
});
