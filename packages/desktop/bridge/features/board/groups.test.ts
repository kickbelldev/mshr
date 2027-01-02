import { join } from "node:path";
import { physical } from "@mshr/core";
import { workDir, type Project, type Work } from "@mshr/project";
import { describe, expect, it } from "vitest";
import type { RunItem } from "../../../../ui/src/contract.js";
import type { Lead } from "../../entities/lead/leads.js";
import { homeOf, keyOf, placeOf } from "../../entities/work/place.js";
import { haltOf } from "../../entities/work/state.js";
import { archiveOf, groupsOf, type Board } from "./groups.js";

const NOW = Date.parse("2026-12-29T10:00:00Z");
const run = (graph: string, extra: Partial<RunItem> = {}): RunItem => ({
  cwd: "/dev/shop", graph, planId: "p1", title: "쿠폰", startedAt: "2026-12-29T09:00:00Z", updatedAt: "2026-12-29T09:58:00Z", state: "working", done: 1, total: 4, stages: [["done"], ["working", "pending"], ["pending"]], ...extra,
});
const work = (id: string, extra: Partial<Work> = {}): Work => ({ id, folders: ["/dev/shop"], text: "쿠폰을 붙여 줘", at: NOW - 60_000, ...extra });
const lead = (id: string, extra: Partial<Lead> = {}): Lead => ({ ...work(id), agent: "claude", state: "working", talk: () => [], ...extra });
const project = (id: string, folders: string[]): Project => ({ id, name: id, folders, setup: {}, at: 1, dir: "" });
const groups = (board: Partial<Board>) => groupsOf({ runs: [], leads: [], works: board.leads ?? [], projects: [], wide: new Set(), at: "", now: NOW, ...board });
const shown = (board: Partial<Board>) => groups(board).map(({ title, works }) => [title, works.map((w) => w.title)]);

describe("groupsOf", () => {
  it("lists a request before it has a plan, then as the run it became", () => {
    const [group] = groups({ leads: [lead("a")] });
    expect(group).toMatchObject({ kind: "loose", works: [{ title: "쿠폰을 붙여 줘", detail: "Working on it", place: "shop", share: undefined, key: keyOf({ cwd: "/dev/shop", graph: "@a" }) }] });
    expect(groups({ leads: [lead("a", { review: true })] })[0]!.works[0]!.detail).toBe("Planning…");
    expect(groups({ runs: [run("@a")], leads: [lead("a")] })).toMatchObject([{ works: [{ title: "쿠폰", share: 0.25 }] }]);
  });

  it("shows what the lead answered when it needed no plan", () => {
    expect(groups({ leads: [lead("a", { state: "done", said: "기한만 봐요." })] })[0]!.works[0]).toMatchObject({ detail: "기한만 봐요.", busy: false, share: undefined, call: { id: "done", says: "기한만 봐요." } });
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

  it("says which folders the user gave, not where the work goes on", () => {
    const runs = [run("@a", { cwd: "/state/a/api" }), run("", { cwd: "/dev/web" })];
    const works = [work("a", { folders: ["/dev/api", "/dev/web"], trees: [{ repo: "/dev/api", path: "/state/a/api", synced: "0" }] })];
    expect(groups({ runs, works })[0]!.works.map((w) => w.folders)).toEqual([["/dev/api", "/dev/web"], ["/dev/web"]]);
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

  it("does not name the folder the app made for work without one", () => {
    const id = "20261230091000-abcd";
    const works = [work(id, { folders: [physical(join(workDir(id), "results"))] })];
    const here = { cwd: works[0]!.folders[0]!, graph: `@${id}` };
    const board = { runs: [run(here.graph, { cwd: here.cwd, state: "user" })], works, projects: [project("가게", ["/dev/shop"])] };
    expect(groups(board)[0]!.works[0]).toMatchObject({ project: "", place: "", folders: [], loose: true });
    expect(shown({ ...board, find: "results" })).toEqual([]);
    expect(homeOf(here, works, board.projects)).toBeUndefined();
    const moved = [{ ...works[0]!, project: "가게" }];
    expect(groups({ ...board, works: moved })[0]!.works[0]).toMatchObject({ project: "가게", place: "가게" });
    expect(homeOf(here, moved, board.projects)?.id).toBe("가게");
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

  it("calls work by the name the user gave it", () => {
    expect(shown({ runs: [run("@a")], works: [work("a", { title: "할인 쿠폰" })] })).toEqual([["Recent", ["할인 쿠폰"]]]);
  });

  it("puts archived work away under its project, even when it waits for the user", () => {
    const projects = [project("가게", ["/dev/shop"])];
    const board = { projects, runs: [run("@a", { title: "치운 일", state: "user" }), run("@b", { title: "끝난 일", state: "done" })], works: [work("a", { archived: true }), work("b")] };
    const [group] = groups(board);
    expect(group).toMatchObject({ kind: "project", works: [{ title: "끝난 일" }], more: 0, archive: { count: 1, works: [], open: false } });
    expect(groups({ ...board, wide: new Set([archiveOf("가게")]) })[0]!.archive).toMatchObject({ open: true, works: [{ title: "치운 일", archived: true }] });
    // 보고 있는 일은 접혀 있어도 보인다.
    expect(groups({ ...board, at: keyOf({ cwd: "/dev/shop", graph: "@a" }) })[0]!.archive!.works).toHaveLength(1);
  });

  it("finds by the title, the request and the folder, archived or not", () => {
    const projects = [project("가게", ["/dev/shop"]), project("도구", ["/dev/tool"])];
    const board = { projects, runs: [run("@a", { title: "할인" }), run("@b", { title: "검색 Index", state: "done" })], works: [work("a", { text: "쿠폰을 붙여 줘" }), work("b", { text: "빠르게", archived: true })] };
    const found = (find: string) => groups({ ...board, find }).map((group) => [group.title, group.works.map((w) => w.title), group.archive?.works.map((w) => w.title)]);
    expect(found("쿠폰")).toEqual([["가게", ["할인"], undefined]]);
    expect(found(" index  빠르게 ")).toEqual([["가게", [], ["검색 Index"]]]);
    expect(found("SHOP".normalize("NFD"))).toEqual([["가게", ["할인"], ["검색 Index"]]]);
    expect(found("없는 말")).toEqual([]);
  });

  it("puts schedules with their project, and finds them by the request", () => {
    const projects = [project("가게", ["/dev/shop"]), project("도구", ["/dev/tool"])];
    const schedules = [{ id: "s1", project: "가게", text: "주문을 확인해 줘" }, { id: "s2", project: "", text: "뉴스를 모아 줘" }];
    const booked = (find = "") => groups({ projects, schedules, find, runs: [run("@a")], works: [work("a", { schedule: "s1" })] }).map((group) => [group.title, group.schedules, group.works.map((w) => w.schedule)]);
    expect(booked()).toEqual([["가게", ["s1"], ["s1"]], ["도구", [], []], ["No project", ["s2"], []]]);
    expect(booked("뉴스")).toEqual([["No project", ["s2"], []]]);
  });

  it("says what can be put away or deleted", () => {
    const entry = (board: Partial<Board>) => groups(board)[0]!.works[0]!;
    expect(entry({ runs: [run("@a")], leads: [lead("a")] })).toMatchObject({ busy: true, own: true });
    // 리드가 죽었으면 맡아 둔 태스크도 멈춘 것이다.
    expect(entry({ runs: [run("@a", { state: "user" })], leads: [lead("a", { state: "stopped" })] })).toMatchObject({ busy: false, own: true });
    // 터미널에서 도는 지도는 앱이 멈추지도 지우지도 않는다.
    expect(entry({ runs: [run("")] })).toMatchObject({ busy: true, own: false });
    expect(entry({ runs: [run("", { state: "done", stages: [["done"]] })], works: [work("p", { graph: { root: "/dev/shop", name: "" } })] })).toMatchObject({ busy: false, own: false });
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
    // 반영하려다 겹쳤으면 목록도 알림도 그렇게 말한다.
    const why = "Not applied: you changed the same files";
    expect(groups({ ...board, leads: [own], clashed: () => true })).toMatchObject([{ works: [{ detail: why, call: { says: why } }] }]);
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
  it("waits for the user to raise the cost limit, unless there is something to answer or nothing left to do", () => {
    const capped = (waits = false) => lead("a", { state: "stopped", limit: 5, spent: 5.1, capped: { waits } });
    expect([haltOf(capped()), haltOf(capped(), planned), haltOf({ ...capped(), review: true }, planned)]).toEqual(["capped", "capped", "capped"]);
    expect(haltOf(capped(), run("a", { state: "user" }))).toBeUndefined();
    const over = (waits: boolean) => haltOf({ ...capped(waits), state: "done" }, run("a", { state: "done" }));
    expect([over(false), over(true)]).toEqual([undefined, "capped"]);
    expect(groups({ runs: [run("@a", { state: "waiting" })], leads: [capped()] })[0]).toMatchObject({ kind: "you", works: [{ detail: "Reached the cost limit of $5" }] });
  });

  it("is stalled when only the lead could continue and it is gone", () => {
    expect(haltOf(lead("a", { state: "done" }), planned)).toBe("stalled");
    expect(haltOf(lead("a", { state: "failed" }), run("a"))).toBe("stalled");
    expect(haltOf(lead("a", { state: "stopped" }))).toBe("stalled");
    // 사용자가 멈췄으면 msh의 그래프도 멈춰 있다.
    expect(haltOf(lead("a", { state: "stopped" }), run("a", { state: "stopped" }))).toBe("stalled");
    expect(haltOf(lead("a", { state: "done" }), run("a", { state: "stopped" }))).toBe("stalled");
  });
  it("is stalled when the lead ended its turn with a step still in its hands", () => {
    const held = run("@a", { handsOnly: true });
    expect([haltOf(lead("a"), held), haltOf(lead("a", { state: "done" }), held)]).toEqual([undefined, "stalled"]);
    expect(groups({ runs: [held], leads: [lead("a", { state: "done" })] })).toMatchObject([{ kind: "you", works: [{ busy: false, detail: "The lead agent stopped before finishing" }] }]);
    // 앱 밖에서 하던 일은 거기 있는 에이전트가 쥐고 있을 수 있다.
    expect(haltOf(lead("a", { state: "done", joined: "left" }), held)).toBeUndefined();
  });
  it("asks about a connected tool while the rest goes on, and calls the user again for each new question", () => {
    const asking = (...ids: string[]) => lead("a", { asking: ids.map((id) => ({ id, tool: "mcp__gmail__send", input: {}, at: 1 })) });
    expect([haltOf(asking("1"), run("a")), haltOf({ ...asking("1"), state: "done" }, run("a", { state: "waiting" }))]).toEqual(["tool", "tool"]);
    const [group] = groups({ runs: [run("@a")], leads: [asking("1", "2")] });
    expect(group).toMatchObject({ kind: "you", works: [{ tone: "user", detail: "Wants to use a tool: Gmail", call: { id: "tool:1,2", says: "Wants to use a tool: Gmail" } }] });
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
