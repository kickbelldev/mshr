import { describe, expect, it } from "vitest";

import { labelsOf, unitsOf } from "./groups.js";

const n = (id: string, needs: string[] = [], kind: "run" | "agent" = "run", title?: string) => ({ id, needs, kind, ...(title ? { title } : {}) });
const shapes = (nodes: ReturnType<typeof n>[]) => unitsOf(nodes).map((u) => u.rows.map((row) => row.map((x) => x.id).join(">")).join(" | "));
const branch = (x: string, from = "root") => [n(`do-${x}`, [from], "agent"), n(`check-${x}`, [`do-${x}`])];
const join = (...xs: string[]) => n("join", xs.map((x) => `check-${x}`));

describe("grouping repeated branches", () => {
  it("groups three or more branches of the same shape between the same tasks", () => {
    const units = unitsOf([n("root"), ...branch("a"), ...branch("b"), ...branch("c"), join("a", "b", "c")]);
    expect(units.map((u) => [u.id, u.needs])).toEqual([["root", []], ["do-a", ["root"]], ["join", ["do-a"]]]);
    expect(shapes([n("root"), ...branch("a"), ...branch("b"), join("a", "b")])).toEqual(["root", "do-a", "check-a", "do-b", "check-b", "join"]);
  });

  it("leaves out a branch with another dependency, step or consumer, so grouping never hides a difference", () => {
    const rest = [...branch("a"), ...branch("b"), ...branch("c")];
    const odd = {
      dependency: [n("extra"), n("do-d", ["root", "extra"], "agent"), n("check-d", ["do-d"])],
      step: [n("do-d", ["root"], "agent"), n("fix-d", ["do-d"], "agent"), n("check-d", ["fix-d"])],
      consumer: [...branch("d"), n("extra", ["check-d"])],
    };
    for (const nodes of Object.values(odd)) {
      const units = shapes([n("root"), ...rest, ...nodes, join("a", "b", "c", "d")]);
      expect(units).toContain("do-a>check-a | do-b>check-b | do-c>check-c");
      expect(units.some((u) => u.includes(" | ") && u.includes("-d"))).toBe(false);
    }
  });

  it("keeps a dependency every branch shares in the middle as one edge", () => {
    const steps = ["a", "b", "c"].flatMap((x) => [n(`do-${x}`), n(`check-${x}`, [`do-${x}`, "core"])]);
    const units = unitsOf([n("core"), ...steps]);
    expect(units.map((u) => [u.id, u.needs])).toEqual([["core", []], ["do-a", ["core"]]]);
  });

  it("groups single-step commands from three, and single-step agent tasks from four", () => {
    const siblings = (kind: "run" | "agent", ...xs: string[]) => xs.map((x) => n(x, ["root"], kind));
    expect(shapes([n("root"), ...siblings("run", "a", "b", "c")])).toEqual(["root", "a | b | c"]);
    expect(shapes([n("root"), ...siblings("agent", "a", "b", "c")])).toHaveLength(4);
    expect(shapes([n("root"), ...siblings("agent", "a", "b", "c", "d")])).toEqual(["root", "a | b | c | d"]);
    expect(shapes([n("root"), ...siblings("run", "a", "b")])).toHaveLength(3);
    expect(shapes([n("root"), ...siblings("run", "a", "b"), ...siblings("agent", "c")])).toHaveLength(4);
  });

  it("groups the checks after a change but not the reviews beside them, which wait for less", () => {
    const checks = ["lint", "types", "test"].map((x) => n(x, ["fix", "deps"]));
    const reviews = ["scope", "browser"].map((x) => n(x, ["fix"], "agent"));
    const units = unitsOf([n("fix"), n("deps"), ...reviews, ...checks, n("draft", ["scope", "browser", "lint", "types", "test"])]);
    expect(units.map((u) => [u.id, u.needs])).toEqual([
      ["fix", []], ["deps", []], ["scope", ["fix"]], ["browser", ["fix"]], ["lint", ["fix", "deps"]], ["draft", ["scope", "browser", "lint"]],
    ]);
  });

  it("places every task once, even in a cycle", () => {
    const nodes = [n("a", ["c"]), n("b", ["a"]), n("c", ["b"]), n("d", ["missing", "d"])];
    expect(unitsOf(nodes).flatMap((u) => u.rows.flat().map((x) => x.id)).sort()).toEqual(["a", "b", "c", "d"]);
  });
});

describe("naming rows and columns", () => {
  const rows = (...titles: string[][]) => titles.map((row, i) => row.map((title, c) => ({ id: `s${c}-item${i}`, title })));
  it("splits titles into what a column shares and what a branch is about", () => {
    expect(labelsOf(rows(["인증 모듈 옮기기", "인증 테스트"], ["결제 모듈 옮기기", "결제 테스트"])))
      .toEqual({ rows: ["인증", "결제"], columns: ["모듈 옮기기", "테스트"] });
    expect(labelsOf(rows(["chrome · Test browser"], ["safari · Test browser"]))).toEqual({ rows: ["chrome", "safari"], columns: ["Test browser"] });
  });
  it("falls back to ids, and to no labels when the rows would be ambiguous", () => {
    expect(labelsOf(rows(["인증을 옮긴다", "인증 테스트"], ["결제를 옮긴다", "결제 테스트"]))).toEqual({ rows: ["item0", "item1"], columns: ["s0", "s1"] });
    expect(labelsOf([[{ id: "lint" }], [{ id: "types" }]])).toBeUndefined();
  });
});
