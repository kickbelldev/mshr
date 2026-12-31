// -C와 cd가 어느 프로젝트를 고르고 어떻게 적는지, 진짜 셸로 확인한다.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { recentFor } from "./recent.js";
import { tempDir } from "./testdir.js";

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let root: string;
let proj: string;
let env: NodeJS.ProcessEnv;

const sh = (script: string) =>
  execFileSync("bash", ["-c", script], { cwd: proj, env, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });

beforeAll(() => {
  // macOS의 /var는 /private/var로 가는 링크다: msh는 물리 경로를 적는다.
  root = tempDir("mshr-boundary-");
  proj = join(root, "proj");
  const bin = join(root, "bin");
  mkdirSync(join(proj, "child"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "msh"), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
  chmodSync(join(bin, "msh"), 0o755);
  env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, MSHR_STATE_DIR: join(root, "state") };
  delete env.MSHR_ROOT;
  delete env.MSHR_GRAPH;
  const yaml = `version: 1\nnodes:\n  a: { run: "echo" }\n`;
  writeFileSync(join(proj, "mshr.yaml"), yaml);
  writeFileSync(join(proj, "child", "mshr.yaml"), yaml);
  sh("msh plan mshr.yaml && msh plan mshr.yaml -g api && (cd child && msh init && msh plan mshr.yaml)");
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the project boundary", () => {
  it("stays inside the nearest project: -C child never reaches the parent's graph", () => {
    // 부모(proj)에는 기본 그래프, kid 안의 sub에는 이름 있는 그래프만
    const sub = join(proj, "sub");
    mkdirSync(join(sub, ".mshr"), { recursive: true });
    writeFileSync(join(sub, "mshr.yaml"), `version: 1\nnodes:\n  a: { run: "echo" }\n`);
    sh(`cd ${sub} && msh plan mshr.yaml -g api`);
    const before = readFileSync(join(proj, ".mshr", "events.jsonl"), "utf8");
    expect(() => sh(`msh -C ${sub} add x --run "echo x"`)).toThrow();
    expect(readFileSync(join(proj, ".mshr", "events.jsonl"), "utf8")).toBe(before);
    expect(() => sh(`msh -C ${sub} status`)).toThrow();
    expect(JSON.parse(sh(`msh -C ${sub} -g api status --json`)).nodes).toHaveProperty("a");
  });

  it("names a project by its physical path, so a link updates the same recent entry", () => {
    const link = join(root, "link");
    symlinkSync(proj, link);
    const recent = () => JSON.parse(sh("msh projects --json")).projects.filter((p: { path: string }) => [proj, link].includes(p.path));
    sh("msh -g api run --foreground");
    expect(recent()).toMatchObject([{ path: proj, graph: "api" }]);
    // 화면이 링크로 물어도 같은 그래프를 찾는다
    vi.stubEnv("MSHR_STATE_DIR", join(root, "state"));
    expect(recentFor(link)).toMatchObject({ path: proj, graph: "api" });
    vi.unstubAllEnvs();
    sh(`msh -C ${link} run --foreground`);
    expect(recent()).toHaveLength(1);
    expect(recent()[0]).toMatchObject({ path: proj });
    expect(recent()[0].graph).toBeUndefined();
  });
});
