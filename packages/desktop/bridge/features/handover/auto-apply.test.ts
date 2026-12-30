import { describe, expect, it } from "vitest";
import type { RunItem } from "../../../../ui/src/contract.js";
import { Clashes } from "../../entities/work/clashes.js";
import { isApplicable } from "./auto-apply.js";
import type { Lead } from "../../entities/lead/leads.js";

const tree = { repo: "/dev/shop", path: "/state/trees/shop", synced: "a" } as NonNullable<Lead["trees"]>[number];
const lead = (extra: Partial<Lead> = {}): Lead => ({ id: "a", folders: ["/dev/shop"], text: "", at: 0, agent: "claude", state: "done", talk: () => [], trees: [tree], end: { [tree.path]: "b" }, ...extra });
const run = (state: RunItem["state"], stages: RunItem["stages"] = [["done"]]) => ({ state, stages }) as RunItem;

describe("isApplicable", () => {
  it("takes work that finished well and left something to apply", () => {
    expect(isApplicable(lead(), run("done"))).toBe(true);
    expect(isApplicable(lead({ end: { [tree.path]: "a" } }), run("done"))).toBe(false);
    expect(isApplicable(lead({ trees: undefined }), run("done"))).toBe(false);
  });

  it("leaves work that failed, stopped, waits for the user or never had a plan", () => {
    for (const state of ["failed", "waiting", "working", "user"] as const) expect(isApplicable(lead(), run(state))).toBe(false);
    for (const state of ["failed", "stopped", "working"] as const) expect(isApplicable(lead({ state }), run("done"))).toBe(false);
    expect(isApplicable(lead({ review: true }), run("waiting", [["pending"]]))).toBe(false);
    expect(isApplicable(lead(), undefined)).toBe(false);
  });

  it("leaves work the user already took to a branch or a pull request", () => {
    expect(isApplicable(lead({ trees: [{ ...tree, branch: { name: "mshr/a", tree: "x" } as typeof tree.branch }] }), run("done"))).toBe(false);
  });
});

describe("Clashes", () => {
  it("remembers the files until the lead works again or the result goes in", () => {
    const clashes = new Clashes();
    expect(clashes.note("a", { clashes: ["a.txt"] })).toBe(true);
    expect(clashes.of(lead())).toEqual(["a.txt"]);
    expect(clashes.of(lead({ state: "working" }))).toBeUndefined();
    expect(clashes.of(lead())).toBeUndefined();
    clashes.note("a", { clashes: ["a.txt"] });
    expect(clashes.note("a", { clashes: [] })).toBe(false);
    expect(clashes.of(lead())).toBeUndefined();
  });
});
