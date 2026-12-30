import type { Work } from "@mshr/project";
import { expect, it } from "vitest";
import type { RunItem } from "../../../../ui/src/contract.js";
import type { Lead } from "../lead/leads.js";
import { findersIn, leadOf, runOf, workOf } from "./place.js";

it("finds the same with an index as one by one", () => {
  const works = [
    { id: "a", folders: ["/shop"], text: "", at: 0, graph: { root: "/shop", name: "x" } },
    { id: "b", folders: ["/shop"], text: "", at: 0, graph: { root: "/shop", name: "x" } },
    { id: "c", folders: ["/tool"], text: "", at: 0, graph: { root: "/tool", name: "" } },
  ] as Work[];
  const runs = [{ cwd: "/shop", graph: "x", past: true }, { cwd: "/shop", graph: "x" }] as RunItem[];
  const leads = works.slice(1) as Lead[];
  const found = findersIn({ works, leads, runs });
  for (const at of [{ cwd: "/shop", graph: "x" }, { cwd: "/shop", graph: "x", plan: "p" }, { cwd: "/tool", graph: "" }, { cwd: "/none", graph: "" }]) {
    expect(found.workOf(at)).toBe(workOf(works, at));
    expect(found.leadOf(at)).toBe(leadOf(leads, at));
    expect(found.runOf(at)).toBe(runOf(runs, at));
  }
  expect([found.workOf({ cwd: "/shop", graph: "x" })?.id, found.leadOf({ cwd: "/shop", graph: "x" })?.id, found.runOf({ cwd: "/shop", graph: "x" })]).toEqual(["a", "b", runs[1]]);
});
