// 패널이 따라갈 대상은 msh가 실제로 돈 호출이 스스로 적는다. 셸이 무엇을 했든(분기, 변수, 서브셸) 진짜 셸로 확인한다.
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
let root: string;
let proj: string;
let env: NodeJS.ProcessEnv;

const sh = (script: string, extra: NodeJS.ProcessEnv = {}) =>
  execFileSync("bash", ["-c", script], { cwd: proj, env: { ...env, ...extra }, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const last = () => JSON.parse(sh("msh last --json || true")) as { call: { dir: string; graph?: string; command: string } | null };

beforeAll(() => {
  // macOS의 /var는 /private/var로 가는 링크다: msh는 물리 경로를 적는다.
  root = realpathSync(mkdtempSync(join(tmpdir(), "mshr-trace-")));
  proj = join(root, "proj");
  const bin = join(root, "bin");
  mkdirSync(join(proj, "child"), { recursive: true });
  mkdirSync(bin);
  writeFileSync(join(bin, "msh"), `#!/bin/sh\nexec "${process.execPath}" "${CLI}" "$@"\n`);
  chmodSync(join(bin, "msh"), 0o755);
  env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, MSHR_STATE_DIR: join(root, "state"), MSHR_SESSION: "s1" };
  delete env.MSHR_ROOT;
  delete env.MSHR_GRAPH;
  delete env.MSHR_NO_TRACE;
  const yaml = `version: 1\nnodes:\n  a: { run: "echo" }\n`;
  writeFileSync(join(proj, "mshr.yaml"), yaml);
  writeFileSync(join(proj, "child", "mshr.yaml"), yaml);
  sh("msh plan mshr.yaml && msh plan mshr.yaml -g api && (cd child && msh init && msh plan mshr.yaml)", { MSHR_NO_TRACE: "1" });
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("the last msh call of a session", () => {
  it("is what actually ran, whatever the shell did", () => {
    sh("msh status");
    expect(last().call).toMatchObject({ dir: proj, command: "status" });
    expect(last().call!.graph).toBeUndefined();
    // 돌지 않은 호출은 남지 않는다
    sh("false && msh -g api status; true");
    expect(last().call!.graph).toBeUndefined();
    sh("msh -g nope status || true"); // 없는 그래프: 아무것도 다루지 않았다
    expect(last().call!.graph).toBeUndefined();
    // 변수는 셸이 펼친 값으로
    sh('G=api; msh -g "$G" status');
    expect(last().call!.graph).toBe("api");
    // export하지 않은 셸 변수는 msh에 가지 않는다
    sh("MSHR_GRAPH=api; msh status");
    expect(last().call!.graph).toBeUndefined();
    sh("export MSHR_GRAPH=api; msh status");
    expect(last().call!.graph).toBe("api");
    // 서브셸·cd: 실제로 돈 폴더의 가장 가까운 프로젝트
    sh("(cd child && msh status); true");
    expect(last().call!.dir).toBe(join(proj, "child"));
    sh("true || cd child; msh status");
    expect(last().call!.dir).toBe(proj);
  });

  it("is not written when no graph was opened (help)", () => {
    sh("msh status");
    sh("msh -g api plan --help");
    expect(last().call!.graph).toBeUndefined();
  });

  it("is not changed by screens reading for themselves, or by other sessions", () => {
    sh("msh -g api status");
    sh("msh status", { MSHR_NO_TRACE: "1" });
    sh("msh status", { MSHR_SESSION: "other" });
    expect(last().call!.graph).toBe("api");
  });
});

describe("the project boundary", () => {
  it("stays inside the nearest project: -C child never reaches the parent's graph", () => {
    // 부모(proj)에는 기본 그래프, kid 안의 sub에는 이름 있는 그래프만
    const sub = join(proj, "sub");
    mkdirSync(join(sub, ".mshr"), { recursive: true });
    writeFileSync(join(sub, "mshr.yaml"), `version: 1\nnodes:\n  a: { run: "echo" }\n`);
    sh(`cd ${sub} && msh plan mshr.yaml -g api`, { MSHR_NO_TRACE: "1" });
    const before = readFileSync(join(proj, ".mshr", "events.jsonl"), "utf8");
    expect(() => sh(`msh -C ${sub} add x --run "echo x"`)).toThrow();
    expect(readFileSync(join(proj, ".mshr", "events.jsonl"), "utf8")).toBe(before);
    expect(() => sh(`msh -C ${sub} status`)).toThrow();
    expect(JSON.parse(sh(`msh -C ${sub} -g api status --json`)).nodes).toHaveProperty("a");
  });

  it("names a project by its physical path, so a link finds the same recent graph", () => {
    const link = join(root, "link");
    symlinkSync(proj, link);
    sh("msh -g api run --foreground", { MSHR_NO_TRACE: "1" });
    const project = (dir: string) => JSON.parse(sh(`msh -C ${dir} last --json`)).project;
    expect(project(proj)).toMatchObject({ path: proj, graph: "api" });
    expect(project(link)).toMatchObject({ path: proj, graph: "api" });
  });
});
