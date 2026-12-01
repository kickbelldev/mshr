import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { recentProjects, recordProject } from "./recent.js";

describe("recent projects", () => {
  let base: string;
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "mshr-recent-"));
    process.env.MSHR_STATE_DIR = join(base, "state");
  });

  const project = (name: string) => {
    const dir = join(base, name);
    mkdirSync(join(dir, ".mshr"), { recursive: true });
    return dir;
  };

  it("lists projects most recent first, once each", () => {
    const a = project("a");
    const b = project("b");
    recordProject(a, 1);
    recordProject(b, 2);
    recordProject(a, 3);
    expect(recentProjects().map((p) => p.path)).toEqual([a, b]);
  });

  it("drops projects whose .mshr/ is gone", () => {
    const a = project("a");
    const b = project("b");
    recordProject(a, 1);
    recordProject(b, 2);
    rmSync(join(b, ".mshr"), { recursive: true });
    expect(recentProjects().map((p) => p.path)).toEqual([a]);
  });

  it("starts empty", () => {
    expect(recentProjects()).toEqual([]);
  });
});
