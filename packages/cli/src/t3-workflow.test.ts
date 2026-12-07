import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";
import { startCommand, workflowSource } from "@mshr/t3code";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { tempDir } from "./testdir.js";

// 실험 기능: T3 Code 워크플로 드라이버(생성된 mshr.ts)를 흉내 낸 T3 런타임에서 진짜 msh와 함께 끝까지 돌려 본다.
// 흉내 런타임은 T3 문서(skills/t3-workflows)의 약속만 따른다: step은 이름마다 한 번, agent.try는 { outcome, value }, ask는 Option.

const CLI = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const env = () => {
  const e = { ...process.env };
  for (const k of ["MSHR_CLIENT", "CLAUDECODE", "CODEX_SANDBOX", "CODEX_THREAD_ID", "T3CODE_THREAD_ID", "MSHR_ROOT", "MSHR_GRAPH"]) delete e[k];
  return e;
};
let dir: string;
beforeEach(() => {
  dir = tempDir("mshr-t3wf-");
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "--allow-empty", "-m", "init"], { cwd: dir });
});
afterEach(() => {
  try {
    msh("stop");
  } catch {}
  rmSync(dir, { recursive: true, force: true });
});
const msh = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: env() });

type Eff = { run: () => Promise<unknown>; [Symbol.iterator](): Generator<Eff, unknown, unknown> };
const eff = (run: () => Promise<unknown>): Eff => ({
  run,
  *[Symbol.iterator]() {
    return yield this;
  },
});
async function drive(gen: Generator<Eff, unknown, unknown>): Promise<unknown> {
  let r = gen.next();
  while (!r.done) {
    let v: unknown;
    try {
      v = await r.value.run();
    } catch (e) {
      r = gen.throw(e);
      continue;
    }
    r = gen.next(v);
  }
  return r.value;
}
class Stopped extends Error {}

/** 흉내 T3 런타임과 생성된 워크플로를 싣는다. agentDoes: 노드 id → 자식 스레드가 할 일. */
async function loadWorkflow(agentDoes: (id: string, brief: string) => { recordsItself: boolean; reply: string }) {
  const names: string[] = [];
  const asked: string[] = [];
  const once = (name: string) => {
    if (names.includes(name)) throw new Error(`duplicate step name ${name}`);
    names.push(name);
  };
  const anySchema: unknown = new Proxy(function () {}, { get: () => anySchema, apply: () => anySchema });
  let def: { name: string; body: (p: unknown) => Eff } | undefined;
  const step = (name: string, _o: unknown, e: Eff) => eff(async () => (once(name), e.run()));
  step.try = (name: string, _o: unknown, e: Eff) =>
    eff(async () => {
      once(name);
      try {
        return { outcome: "done", value: await e.run() };
      } catch (err) {
        return { outcome: "failed", reason: String(err) };
      }
    });
  const agentTry = (name: string, o: { brief: string; title: string }) =>
    eff(async () => {
      once(name);
      const id = o.title.match(/^msh ([^:]+):/)![1]!;
      const job = agentDoes(id, o.brief);
      if (job.recordsItself) {
        // 자식은 프롬프트 끝의 done 명령을 그대로 부른다 (msh 대신 이 CLI).
        const line = o.brief.match(/^- done: msh (.*)$/m)![1]!.replace('"..."', '"child did it"');
        execFileSync("sh", ["-c", `'${process.execPath}' '${CLI}' ${line}`], { env: env() });
      }
      return { outcome: "done", value: job.reply, thread: { id: `th-${id}` } };
    });
  const T3 = {
    workflow: (name: string, _o: unknown, body: (p: unknown) => Eff) => (def = { name, body }),
    step,
    agent: { try: agentTry },
    ask: (name: string) => eff(async () => (once(name), asked.push(name), { _tag: "Some", value: { choice: "continue" } })),
    stop: (reason: string) => eff(async () => Promise.reject(new Stopped(reason))),
    title: () => eff(async () => undefined),
  };
  const Effect = {
    fn: (g: (...a: unknown[]) => Generator<Eff, unknown, unknown>) => (...a: unknown[]) => eff(() => drive(g(...a))),
    tryPromise: (o: { try: () => Promise<unknown>; catch: (e: unknown) => unknown }) =>
      eff(async () => {
        try {
          return await o.try();
        } catch (e) {
          throw o.catch(e);
        }
      }),
    map: (e: Eff, f: (v: unknown) => unknown) => eff(async () => f(await e.run())),
    all: (es: Eff[]) => eff(() => Promise.all(es.map((e) => e.run()))),
  };
  const Option = { isNone: (o: { _tag: string }) => o._tag === "None" };
  Object.assign(globalThis, { T3, Effect, Schema: anySchema, Option });
  const ts = workflowSource([process.execPath, CLI]);
  const js = transformSync(ts, { loader: "ts", format: "esm" }).code;
  const file = join(dir, `wf-${names.length}-${Date.now()}.mjs`);
  writeFileSync(file, js);
  await import(pathToFileURL(file).href);
  return { def: def!, names, asked };
}

describe("T3 Code workflow driver (experimental)", () => {
  it("drives a graph to the end: claims ready nodes, runs them as agent threads, finishes the ones a thread left unrecorded", async () => {
    msh("add", "a", "--agent", "Write a");
    msh("add", "c", "--agent", "Write c");
    msh("add", "b", "--agent", "Combine a", "--needs", "a");
    const seen: string[] = [];
    const { def, names } = await loadWorkflow((id) => {
      seen.push(id);
      // c는 msh done을 잊는다: 드라이버가 배정 토큰으로 대신 끝낸다.
      return { recordsItself: id !== "c", reply: `${id} reply` };
    });
    expect(def.name).toBe("mshr");
    const result = await def.body({ root: dir, graph: "main" }).run();
    expect(result).toBe("all nodes finished");
    expect(seen.sort()).toEqual(["a", "b", "c"]);
    const status = JSON.parse(msh("status", "--json")) as { nodes: Record<string, { status: string; summary?: string }> };
    expect(Object.values(status.nodes).map((n) => n.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
    // a의 기록은 자식의 것이고, 드라이버의 늦은 done은 거절됐다 (같은 토큰은 두 번 쓰이지 않는다).
    expect(msh("show", "a")).toContain("child did it");
    expect(msh("show", "c")).toContain("c reply");
    expect(names[0]).toBe("run");
    expect(names.filter((n) => n.startsWith("node/"))).toHaveLength(3);
  }, 60_000);

  it("asks a person when a node fails, and stops once nothing can run", async () => {
    msh("add", "broken", "--run", "exit 3");
    msh("add", "after", "--agent", "Use broken", "--needs", "broken");
    const { def, asked } = await loadWorkflow(() => ({ recordsItself: true, reply: "" }));
    await expect(def.body({ root: dir }).run()).rejects.toThrow(/stopped: idle/);
    expect(asked).toEqual(["failed/1"]);
  }, 60_000);

  it("writes the workflow only on the explicit opt-in, and marks it experimental", () => {
    const wfDir = join(dir, "wf");
    const e = { ...env(), T3CODE_WORKFLOWS: wfDir };
    const run = (...args: string[]) => execFileSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: "utf8", env: e });
    run("connect", "t3code");
    expect(existsSync(join(wfDir, "mshr.ts"))).toBe(false);
    const out = run("connect", "t3code", "--workflow");
    expect(out).toMatch(/^EXPERIMENTAL/);
    expect(out).toContain(startCommand(dir));
    expect(readFileSync(join(wfDir, "mshr.ts"), "utf8")).toContain("EXPERIMENTAL");
    expect(() => run("connect", "codex", "--workflow")).toThrow(/T3 Code feature/);
  });
});
