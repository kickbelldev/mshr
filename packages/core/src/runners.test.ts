import { currentPlan } from "./plan.js";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, fstatSync, mkdtempSync, readdirSync, readFileSync, statSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWorker } from "./engine.js";
import { planWarnings, validateGraph } from "./graph.js";
import { patchGraph } from "./patch.js";
import { launchOf, PRESET_RUNNERS, resolveNodeRunner } from "./runners.js";
import { deriveState } from "./state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";

let root: string;
let store: Store;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-runner-"));
  store = Store.init(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const statuses = () => Object.fromEntries([...deriveState(store.events()).nodes].map(([id, ns]) => [id, ns.status]));

describe("headless agent runners", () => {
  it.each(["cached", "handed-over", "runner", "run"])("preserves artifacts when a stale %s decision is rejected", async (mode) => {
    const node = mode === "runner" ? { agent: "old instruction", runner: "fake" }
      : mode === "handed-over" ? { agent: "old instruction" } : { run: "echo ok", inputs: [] };
    store.append({ type: "plan", graph: { version: 1, runners: { fake: "cat" }, nodes: { a: node } } });
    if (mode === "cached") {
      await runWorker(store);
      store.append({ type: "reset" });
    }
    const key = join(store.runDir("a"), "key.json");
    const prompt = join(store.runDir("a"), "prompt.md");
    writeFileSync(key, "last approved key");
    writeFileSync(prompt, "last approved prompt");
    const lock = store.withLock.bind(store);
    vi.spyOn(store, "withLock").mockImplementationOnce((fn) => {
      store.append({ type: "plan", graph: { version: 1, nodes: {} } });
      return lock(fn);
    });
    await runWorker(store);
    expect(readFileSync(key, "utf8")).toBe("last approved key");
    expect(readFileSync(prompt, "utf8")).toBe("last approved prompt");
  });

  it("keeps what the built-in claude does apart from its result, while it runs", async () => {
    // claude --output-format stream-json이 찍는 순서. 한 줄이 두 번에 나뉘어 올 수 있고, 마지막 줄에는 줄바꿈이 없을 수 있다.
    writeFileSync(join(root, "claude"), `#!/bin/sh
case "$*" in *"--output-format stream-json --verbose"*) ;; *) exit 9 ;; esac
echo '{"type":"system","subtype":"init","cwd":"/work"}'
echo 'warning: slow' >&2
printf '{"type":"assistant","message":{"content":[{"type":"text","text":"파'
sleep 0.1
echo '일부터 볼게요."}]}}'
until [ -e go ]; do sleep 0.05; done
printf '{"total_cost_usd":0.02,"is_error":false,"result":"wrote a.js\\\\nDONE","type":"result"}'
`);
    chmodSync(join(root, "claude"), 0o755);
    vi.stubEnv("PATH", `${root}:${process.env.PATH}`);
    writeFileSync(store.logPath("a"), "");
    writeFileSync(store.stepsPath("a"), "the attempt before\n");
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { agent: "x", runner: "claude" } } } });
    const running = runWorker(store);
    const steps = () => (existsSync(store.stepsPath("a")) ? readFileSync(store.stepsPath("a"), "utf8").trim().split("\n") : []);
    await vi.waitFor(() => expect(steps().map((line) => JSON.parse(line).type)).toEqual(["system", "assistant"]), { timeout: 5000 });
    expect(JSON.parse(steps()[1]!).message.content[0].text).toBe("파일부터 볼게요.");
    writeFileSync(join(root, "go"), "");
    await running;
    vi.unstubAllEnvs();
    // 뒤의 작업과 캐시가 읽는 로그는 결과만 찍게 했을 때와 같다.
    const log = readFileSync(store.logPath("a"), "utf8").split("\n");
    expect(log[0]).toBe("warning: slow");
    expect(JSON.parse(log[1]!)).toMatchObject({ type: "result", result: "wrote a.js\nDONE" });
    expect(log).toHaveLength(2);
    expect(steps()).toHaveLength(2);
    expect(store.events().at(-1)).toMatchObject({ type: "finish", status: "succeeded", summary: "wrote a.js", costUsd: 0.02 });
    // 캐시로 되살린 결과에는 다른 실행의 기록을 붙이지 않는다.
    store.restoreLog("some-key", "a");
    expect(existsSync(store.stepsPath("a"))).toBe(false);
  });

  it("validates planner ops against the graph at finish lock acquisition", async () => {
    const ops = JSON.stringify([{ op: "remove", id: "obsolete" }]);
    store.append({ type: "plan", graph: { version: 1, nodes: {
      plan: { run: `echo '${ops}' > "$MSHR_RESULT"`, planner: true },
    } } });
    const lock = store.withLock.bind(store);
    const result = join(store.runDir("plan"), "result.json");
    let edited = false;
    store.withLock = (fn) => {
      if (!edited && existsSync(result)) {
        edited = true;
        patchGraph(store, [{ op: "add", id: "obsolete", node: { run: "true", needs: ["plan"] } }]);
      }
      return lock(fn);
    };
    await runWorker(store);
    expect(edited).toBe(true);
    expect(statuses()).toEqual({ plan: "succeeded" });
  });

  it("records one finish when a child emits both spawn error and close", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "true", cwd: "missing" } } } });
    await runWorker(store);
    // Let the child close its stdio after the error callback has completed.
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(store.events().filter(e => e.type === "finish")).toMatchObject([{ exitCode: 127, status: "failed" }]);
  });

  it.skipIf(!existsSync("/dev/fd"))("fails cleanly and closes the prompt descriptor when spawn throws synchronously", async () => {
    store.append({ type: "plan", graph: { version: 1, runners: { bad: "bad\0command" }, nodes: { a: { agent: "go", runner: "bad" } } } });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "failed" });
    expect(store.events().filter((e) => e.type === "finish")).toMatchObject([
      { status: "failed", exitCode: 127, summary: expect.stringMatching(/spawn error:.*null bytes/i) },
    ]);
    const prompt = statSync(join(store.runDir("a"), "prompt.md"));
    const open = readdirSync("/dev/fd").filter(fd => {
      try {
        const file = fstatSync(Number(fd));
        return file.dev === prompt.dev && file.ino === prompt.ino;
      } catch {
        return false; // readdir already closed its own descriptor
      }
    });
    expect(open).toEqual([]);
  });

  it("runs agent nodes in parallel up to the runner's max", async () => {
    const graph: GraphSpec = {
      version: 1,
      runner: "fake",
      // 돌고 있는 노드마다 표시 파일을 두고, 시작할 때 동시에 몇 개가 도는지 적는다 (시계 대신 겹침으로 확인).
      runners: {
        fake: {
          command: `cat > /dev/null; touch "${root}/$MSHR_NODE.on"; ls "${root}" | grep -c '\\.on$' >> "${root}/peaks"; sleep 0.5; rm "${root}/$MSHR_NODE.on"; echo "done $MSHR_NODE"`,
          max: 2,
        },
      },
      nodes: {
        a: { agent: "do a" },
        b: { agent: "do b" },
        c: { agent: "do c" },
        join: { run: "echo joined", needs: ["a", "b", "c"] },
      },
    };
    expect(validateGraph(graph)).toEqual([]);
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    expect(statuses()).toEqual({ a: "succeeded", b: "succeeded", c: "succeeded", join: "succeeded" });
    // max 2: 둘은 겹쳐 돌고(병렬), 셋이 한꺼번에 돌지는 않는다(상한). 느린 기계에서도 시간에 기대지 않는다.
    const peak = Math.max(...readFileSync(join(root, "peaks"), "utf8").trim().split("\n").map(Number));
    expect(peak).toBe(2);
    expect(deriveState(store.events()).nodes.get("a")?.summary).toContain("done a");
  });

  it("keys a shared wrapper by its effective runner settings", async () => {
    const command = 'echo "$MSHR_MODEL/$MSHR_REASONING_EFFORT"';
    const graph: GraphSpec = {
      version: 1, runner: "claude", runners: { claude: command, codex: command },
      nodes: { a: { agent: "review", model: "fast" } },
    };
    for (const [runner, expected] of [["claude", "haiku/"], ["codex", "/low"]] as const) {
      store.append({ type: "plan", graph: { ...graph, runner } });
      await runWorker(store, { pollMs: 20 });
      expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "succeeded", summary: expected });
    }
  });

  it("passes the node's model to the runner as env, mapped by the runner's tiers", async () => {
    const graph: GraphSpec = {
      version: 1,
      runners: { claude: 'echo "tier=$MSHR_MODEL_TIER model=$MSHR_MODEL"', antigravity: 'echo "tier=$MSHR_MODEL_TIER model=$MSHR_MODEL"' },
      nodes: { a: { agent: "a", runner: "claude", model: "deep" }, b: { agent: "b", runner: "antigravity", model: "fast" }, c: { agent: "c", runner: "antigravity" } },
    };
    expect(validateGraph(graph)).toEqual([]);
    expect(validateGraph({ version: 1, nodes: { r: { run: "true", model: "fast" } } })).toEqual([{ node: "r", message: "`model` only applies to agent nodes" }]);
    store.append({ type: "plan", graph });
    // 워커가 물려받은 값은 노드에 새지 않는다.
    process.env.MSHR_MODEL = "inherited";
    try {
      await runWorker(store, { pollMs: 20 });
    } finally {
      delete process.env.MSHR_MODEL;
    }
    const summary = (id: string) => deriveState(store.events()).nodes.get(id)?.summary;
    expect(summary("a")).toContain("tier=deep model=opus");
    expect(summary("b")?.trim()).toBe("tier=fast model=");
    expect(summary("c")).toContain("tier= model=");
  });

  it("passes the instruction and upstream summaries in the prompt", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { echo: "cat" },
        nodes: { t: { run: "echo 7 tests passed" }, review: { agent: "review it", runner: "echo", needs: ["t"] } },
      },
    });
    await runWorker(store);
    const prompt = readFileSync(join(store.dir, "runs", "review", "prompt.md"), "utf8");
    expect(prompt).toContain("review it");
    expect(prompt).toContain("7 tests passed");
  });

  it("treats a FAILED: summary or a non-zero exit as failure", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { giveup: 'cat >/dev/null; echo "FAILED: spec is ambiguous"', crash: "exit 3" },
        nodes: {
          a: { agent: "x", runner: "giveup" },
          b: { agent: "y", runner: "crash" },
          after: { run: "echo", needs: ["a"] },
        },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "failed", b: "failed", after: "blocked" });
  });

  it("keeps host as the default and caches runner results", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { fake: "cat >/dev/null; echo ok" },
        nodes: { h: { agent: "host does this" }, r: { agent: "runner does this", runner: "fake" } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ h: "ready", r: "succeeded" });
    store.append({ type: "reset" });
    await runWorker(store);
    expect(statuses()).toEqual({ h: "ready", r: "cached" });
  });

  it("reports an invalid graph default at the declaration even when a team overrides it", () => {
    expect(validateGraph({ version: 1, runner: "missing", teams: { t: { runner: "codex" } },
      nodes: { review: { agent: "check", team: "t" } } })).toEqual([{ message: "unknown runner: missing (graph default)" }]);
  });

  it("rejects unknown runners", () => {
    expect(validateGraph({ version: 1, nodes: { a: { agent: "x", runner: "nope" } } })[0]?.message).toContain(
      "unknown runner",
    );
  });
});

describe("rerun with a note", () => {
  it("adds the note to the retried agent's prompt and re-runs downstream", async () => {
    const { patchGraph } = await import("./patch.js");
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { fake: 'cat "$MSHR_PROMPT_FILE" > /dev/null; echo attempt' },
        nodes: { impl: { agent: "implement", runner: "fake" }, check: { run: "echo checked", needs: ["impl"] } },
      },
    });
    await runWorker(store);
    patchGraph(store, [{ op: "rerun", id: "impl", note: "test X failed: off by one" }]);
    await runWorker(store);
    const prompt = readFileSync(join(store.dir, "runs", "impl", "prompt.md"), "utf8");
    expect(prompt).toContain("off by one");
    expect(store.events().filter((e) => e.type === "start" && e.id === "check")).toHaveLength(2);
  });
});

describe("agentSummary", async () => {
  const { agentSummary } = await import("./agent-output.js");
  it("only treats a final FAILED: <reason> line as failure", () => {
    expect(agentSummary("did it\nFAILED: no. all good\n").failed).toBe(false);
    expect(agentSummary("FAILED: x happened\nbut then I fixed it\nDONE").failed).toBe(false);
    const r = agentSummary("tried\n**FAILED: SPEC.md is missing**");
    expect(r.failed).toBe(true);
    expect(r.summary.split("\n")[0]).toBe("FAILED: SPEC.md is missing");
  });
  it.each(["no access to the repo", "no spec", "No errors file to read", "none of the tests pass", "nothing was written", "n/a token in config", "no.env is missing", "**no** network", ""])(
    "records FAILED: %s as a failure",
    (reason) => {
      const r = agentSummary(`tried\nFAILED: ${reason}`);
      expect(r).toEqual({ summary: `FAILED: ${reason.replaceAll("*", "")}`.trim() + "\ntried", failed: true });
    },
  );
  it.each(["no", "No.", "none", "None!", "nothing", "N/A", "no, all good", "none - all steps passed", "n/a (all done)", "no errors", "no issues."])(
    "does not record FAILED: %s as a failure",
    (answer) => expect(agentSummary(`did it\nFAILED: ${answer}`)).toEqual({ summary: "did it", failed: false }),
  );
  it("reads claude --output-format json", () => {
    const r = agentSummary(JSON.stringify({ result: "wrote a.js\nDONE", total_cost_usd: 0.012, is_error: false }));
    expect(r).toEqual({ summary: "wrote a.js", failed: false, costUsd: 0.012 });
  });

  // claude 2.1.358이 로그인 만료(401)에 내는 순서대로: 이유(result)는 긴 JSON의 끝쪽에 있고 종료 코드는 1이다.
  const expired = "Failed to authenticate. API Error: 401 OAuth token has expired. Please obtain a new token or refresh your existing token.";
  const authError = JSON.stringify({
    duration_api_ms: 0, session_id: "s", total_cost_usd: 0.03, usage: { input_tokens: 0, note: "x".repeat(6000) },
    terminal_reason: "api_error", is_error: true, subtype: "success", api_error_status: 401, result: expired, type: "result",
  });
  it("puts the reason first when the CLI reports an error", () => {
    const expected = { summary: `agent error: ${expired}`, failed: true, costUsd: 0.03 };
    expect(agentSummary(authError, 1)).toEqual(expected);
    expect(agentSummary(authError, 0)).toEqual(expected);
    expect(agentSummary(`warning: slow\n${authError}\nwarning: bye\n`, 1)).toEqual(expected);
  });
  it("keeps the first line of a long report", () => {
    const details = Array.from({ length: 12 }, (_, i) => `- detail ${i}`);
    const result = ["Fixed the parser.", "", ...details, "DONE"].join("\n");
    expect(agentSummary(JSON.stringify({ type: "result", result })).summary).toBe(["Fixed the parser.", "...", ...details.slice(-7)].join("\n"));
  });
  // codex-cli 0.180.0의 codex exec가 stderr와 stdout에 내는 순서.
  it("reads the reply of codex exec, not its transcript", () => {
    const transcript = "OpenAI Codex\n--------\nuser\ndo it\n\ncodex\nLooking at it.\nexec\nls\n";
    const reply = "Fixed the parser.\n\n- changed a.js\nDONE\n";
    const summary = "Fixed the parser.\n- changed a.js";
    expect(agentSummary(`${transcript}codex\n${reply}tokens used\n1,234\n${reply}`)).toEqual({ summary, failed: false });
    // stdout이 먼저 로그에 닿은 경우
    expect(agentSummary(`${reply}${transcript}codex\n${reply}tokens used\n1,234\n`)).toEqual({ summary, failed: false });
    expect(agentSummary(`${transcript}codex\nFAILED: SPEC.md is missing\ntokens used\n15\nFAILED: SPEC.md is missing`)).toEqual({ summary: "FAILED: SPEC.md is missing", failed: true });
  });
  it("uses errors or the subtype when the CLI gives no result text", () => {
    const error = (extra: object) => agentSummary(JSON.stringify({ type: "result", is_error: true, subtype: "error_max_turns", ...extra }), 1).summary;
    expect(error({ errors: ["Reached maximum number of turns (3)"] })).toBe("agent error: Reached maximum number of turns (3)");
    expect(error({})).toBe("agent error: error_max_turns");
  });
  it("shows the other output when the command fails after the agent said it was done", () => {
    const ok = JSON.stringify({ type: "result", result: "wrote a.js\nDONE", is_error: false });
    expect(agentSummary(`${ok}\nhook error: disk full`, 2)).toEqual({ summary: "exit 2\nhook error: disk full\n...\nwrote a.js", failed: true });
  });
  it("records the reason, not the raw JSON, for a headless node", async () => {
    writeFileSync(join(root, "out.json"), authError);
    store.append({ type: "plan", graph: { version: 1, runners: { cli: "cat out.json; exit 1" }, nodes: { a: { agent: "x", runner: "cli" } } } });
    await runWorker(store);
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "failed", summary: `agent error: ${expired}`, totalCostUsd: 0.03 });
  });
});

describe("retries and overrides", () => {
  it("keeps a retry across worker restarts and renews it on reset and rerun", async () => {
    store.append({ type: "plan", graph: { version: 1, nodes: { a: { run: "exit 1", retries: 1 } } } });
    const requeues = () => store.events().filter(e => e.type === "requeue");
    await expect(runWorker(store, { onTick: () => {
      if (requeues().length) throw new Error("stop after requeue");
    } })).rejects.toThrow("stop after requeue");
    await runWorker(new Store(store.root));
    expect(requeues()).toHaveLength(1);
    expect(statuses().a).toBe("failed");

    store.append({ type: "reset" });
    await runWorker(store);
    expect(requeues()).toHaveLength(2);
    patchGraph(store, [{ op: "rerun", id: "a" }]);
    await runWorker(store);
    expect(requeues()).toHaveLength(3);
  });

  it("keeps the configured retry when a running headless agent node is rerun", async () => {
    const started = join(root, "started");
    const count = join(root, "count");
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: {
          slow: `echo x >> "${count}"; if [ ! -f "${started}" ]; then touch "${started}"; sleep 5; fi; echo "FAILED: boom"`,
        },
        nodes: { a: { agent: "go", runner: "slow", retries: 1 } },
      },
    });
    let reran = false;
    await runWorker(store, {
      pollMs: 20,
      onTick: () => {
        if (!reran && existsSync(started)) {
          reran = true;
          patchGraph(store, [{ op: "rerun", id: "a" }]);
        }
      },
    });
    expect(reran).toBe(true);
    expect(store.events().filter((e) => e.type === "requeue")).toHaveLength(1);
    expect(statuses().a).toBe("failed");
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(3);
  });

  it("keeps the configured retry when a running run node is rerun", async () => {
    const started = join(root, "started");
    const release = join(root, "release");
    const count = join(root, "count");
    store.append({
      type: "plan",
      graph: {
        version: 1,
        nodes: {
          a: {
            run: `echo x >> "${count}"; if [ ! -f "${started}" ]; then touch "${started}"; while [ ! -f "${release}" ]; do sleep 0.02; done; fi; exit 1`,
            retries: 1,
          },
        },
      },
    });
    let reran = false;
    await runWorker(store, {
      pollMs: 20,
      onTick: () => {
        if (!reran && existsSync(started)) {
          reran = true;
          patchGraph(store, [{ op: "rerun", id: "a" }]);
          writeFileSync(release, "go");
        }
      },
    });
    expect(reran).toBe(true);
    expect(store.events().filter((e) => e.type === "requeue")).toHaveLength(1);
    expect(statuses().a).toBe("failed");
    expect(readFileSync(count, "utf8").trim().split("\n")).toHaveLength(3);
  });

  it("retries a failing node with the failure as feedback", async () => {
    const counter = join(root, "n");
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: {
          flaky: `cat "$MSHR_PROMPT_FILE" >> ${root}/prompts; echo x >> ${counter}; if [ $(wc -l < ${counter}) -lt 2 ]; then echo "FAILED: boom"; else echo ok; fi`,
        },
        nodes: { a: { agent: "do", runner: "flaky", retries: 1 } },
      },
    });
    await runWorker(store, { pollMs: 20 });
    expect(statuses()).toEqual({ a: "succeeded" });
    expect(readFileSync(join(root, "prompts"), "utf8")).toContain("Attempt 1 failed");
  });

  it("lets the lead take over a failed agent node and finish it, which unblocks downstream", async () => {
    const { completeAgent } = await import("./agent.js");
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { no: 'echo "FAILED: unsure"' },
        nodes: { a: { agent: "do", runner: "no" }, b: { run: "echo b", needs: ["a"] } },
      },
    });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "failed", b: "blocked" });
    completeAgent(store, "a", { takeover: true, planId: currentPlan(store.events())!.id, summary: "checked by hand" });
    await runWorker(store);
    expect(statuses()).toEqual({ a: "succeeded", b: "succeeded" });
  });

  it("stops an in-flight agent run when it is rerun with a note, and runs once more with the note", async () => {
    // 노트가 없으면 오래 걸리고, 노트("use plan B")가 있으면 바로 끝난다.
    const graph: GraphSpec = {
      version: 1,
      runners: { slow: `if grep -q "plan B" "$MSHR_PROMPT_FILE"; then echo "done with B"; else sleep 5; echo "done slowly"; fi` },
      nodes: { fix: { agent: "fix it", runner: "slow" } },
    };
    store.append({ type: "plan", graph });
    const t0 = Date.now();
    const worker = runWorker(store, { pollMs: 50 });
    while (deriveState(store.events()).nodes.get("fix")?.status !== "running") await new Promise((r) => setTimeout(r, 20));
    patchGraph(store, [{ op: "rerun", id: "fix", note: "use plan B" }]);
    await worker;
    expect(Date.now() - t0).toBeLessThan(4000);
    const ns = deriveState(store.events()).nodes.get("fix")!;
    expect(ns).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(ns.summary).toContain("done with B");
    const finishes = store.events().filter((e) => e.type === "finish");
    expect(finishes[0]!.summary).toMatch(/^stopped: rerun requested/);
  });

  it("does not stop a rerun's own run when msh run re-evaluates afterwards", async () => {
    const graph: GraphSpec = {
      version: 1,
      runners: { slowish: 'cat > /dev/null; sleep 0.8; echo "done $MSHR_NODE"' },
      nodes: { a: { agent: "do a", runner: "slowish" } },
    };
    store.append({ type: "plan", graph });
    await runWorker(store);
    patchGraph(store, [{ op: "rerun", id: "a", note: "again" }]);
    const worker = runWorker(store, { pollMs: 50 });
    while (deriveState(store.events()).nodes.get("a")?.status !== "running") await new Promise((r) => setTimeout(r, 20));
    store.append({ type: "reset" }); // msh run
    await worker;
    const finishes = store.events().filter((e) => e.type === "finish");
    expect(finishes.some((e) => /^stopped/.test((e as { summary: string }).summary))).toBe(false);
    // 재평가는 방금 결과를 캐시에서 받는다 (다시 돌지 않는다).
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "cached", attempts: 2 });
  });

  it("keeps the rerun feedback if a reset overlaps a failed headless review", async () => {
    store.append({
      type: "plan",
      graph: {
        version: 1,
        runners: { review: 'if grep -q "check again" "$MSHR_PROMPT_FILE"; then echo "FAILED: new finding"; else echo DONE; fi' },
        nodes: { a: { agent: "audit", runner: "review" } },
      },
    });
    await runWorker(store);
    patchGraph(store, [{ op: "rerun", id: "a", note: "check again" }]);
    const worker = runWorker(store);
    expect(deriveState(store.events()).nodes.get("a")?.status).toBe("running");
    store.append({ type: "reset" });
    await worker;
    expect(deriveState(store.events()).nodes.get("a")).toMatchObject({ status: "failed", summary: "FAILED: new finding" });
  });

  it("sends a failed check back to the node it fixes, with the check output as the note", async () => {
    // 에이전트는 노트가 있을 때만 짧게 쓴다. 검사는 10단어 이하만 통과.
    const graph: GraphSpec = {
      version: 1,
      runners: { w: `if grep -q "too long" "$MSHR_PROMPT_FILE"; then echo "short text" > out.txt; else echo "one two three four five six seven eight nine ten eleven twelve" > out.txt; fi; echo DONE` },
      nodes: {
        write: { agent: "write out.txt", runner: "w" },
        check: { run: 'n=$(wc -w < out.txt | tr -d "[:space:]"); echo "$n words"; [ "$n" -le 10 ] || { echo "too long: $n words"; exit 1; }', needs: ["write"], fixes: "write" },
      },
    };
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const st = deriveState(store.events());
    expect(st.nodes.get("check")).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(st.nodes.get("write")).toMatchObject({ status: "succeeded", attempts: 2 });
    expect(readFileSync(join(store.dir, "runs", "write", "prompt.md"), "utf8")).toMatch(/check failed after your change \(automatic send-back 1\/2\)[\s\S]*too long: 12 words/);
  });

  it("stops sending back after the allowed rounds", async () => {
    const graph: GraphSpec = {
      version: 1,
      runners: { w: "echo DONE" },
      nodes: { write: { agent: "write", runner: "w" }, check: { run: 'echo x >> tries; n=$(wc -l < tries); echo "$n"; [ "$n" -ge 3 ]', needs: ["write"], fixes: "write", retries: 1 } },
    };
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const st = deriveState(store.events());
    expect(st.nodes.get("check")).toMatchObject({ status: "failed", attempts: 2 });
    expect(st.nodes.get("write")!.attempts).toBe(2);
    expect(store.events().filter(e => e.type === "patch")).toMatchObject([{ reset: expect.arrayContaining(["check"]) }]);
  });

  it("counts send-back rounds again after the check has passed", async () => {
    // 검사가 한 번 통과한 뒤 다시 실패하면(입력이 바뀜) 돌려보내기 횟수를 처음부터 센다.
    const graph: GraphSpec = {
      version: 1,
      runners: { w: 'if grep -q "send-back" "$MSHR_PROMPT_FILE"; then echo ok > out.txt; fi; echo DONE' },
      nodes: { write: { agent: "write", runner: "w" }, check: { run: "cat in.txt out.txt; grep -q ok out.txt", needs: ["write"], fixes: "write", retries: 1, inputs: ["in.txt"] } },
    };
    writeFileSync(join(root, "in.txt"), "1");
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    expect(deriveState(store.events()).nodes.get("check")!.status).toBe("succeeded");
    writeFileSync(join(root, "out.txt"), "bad");
    writeFileSync(join(root, "in.txt"), "2");
    store.append({ type: "reset" });
    await runWorker(store, { pollMs: 20 });
    expect(deriveState(store.events()).nodes.get("check")!.status).toBe("succeeded");
  });

  it("stops sending back when the check fails exactly as before (the check may be broken)", async () => {
    const graph: GraphSpec = {
      version: 1,
      runners: { w: "echo DONE" },
      nodes: { write: { agent: "write", runner: "w" }, check: { run: "echo 'Cannot find module test/'; exit 1", needs: ["write"], fixes: "write", retries: 5 } },
    };
    store.append({ type: "plan", graph });
    await runWorker(store, { pollMs: 20 });
    const st = deriveState(store.events());
    expect(st.nodes.get("check")).toMatchObject({ status: "failed", attempts: 2 });
    expect(st.nodes.get("check")!.summary).toMatch(/failed exactly as on the previous try/);
    expect(st.nodes.get("write")!.attempts).toBe(2);
  });
});

it("opens a graph folder outside the repository to the built-in runners, and leaves custom ones alone", () => {
  const launch = (runner: string, away: boolean, skills?: string[]) => launchOf(resolveNodeRunner({ version: 1, nodes: {} }, { agent: "x", runner, ...(skills ? { skills } : {}) })!, away);
  expect(launch("claude", false).command).toMatch(/^claude -p /);
  expect(launch("claude", true).command).toMatch(/^claude --add-dir "\$MSHR_DIR" -p /);
  // 스킬을 받는 작업도 앞 작업의 결과를 읽고 제 결과를 써야 한다.
  expect(launch("claude", true, ["review"]).command).toMatch(/^claude --add-dir "\$MSHR_DIR" -p .*Read\(\/\$MSHR_SKILLS_DIR/);
  // 로그인 셸이면 사용자가 전에 깐 msh가 먼저 잡힌다. 캐시 키가 되는 명령에는 넣지 않는다.
  for (const away of [false, true]) expect(launch("codex", away).command).toMatch(/^codex exec -c allow_login_shell=false /);
  expect(PRESET_RUNNERS.codex!.command).not.toContain("allow_login_shell");
  expect(launch("codex", true).command).toContain('--add-dir "$MSHR_DIR"');
  // 앱은 Git 저장소가 아닌 폴더에서도 일을 맡긴다. 터미널에서 돌릴 때는 codex의 확인을 그대로 둔다.
  expect([false, true].map((away) => launch("codex", away).command.includes("--skip-git-repo-check"))).toEqual([false, true]);
  // 웹은 MSHR_WEB이 있을 때만 열린다.
  const seen = (command: string, web: string) => execFileSync("sh", ["-c", `claude() { printf '%s\\n' "$@"; }; codex() { claude "$@"; }; ${command}`], { encoding: "utf8", env: { ...process.env, MSHR_WEB: web, MSHR_PROMPT_FILE: "/dev/null" } });
  for (const [runner, open] of [["claude", ",WebSearch,WebFetch"], ["codex", "web_search=live"]] as const) expect([seen(launch(runner, true).command, "1").includes(open), seen(launch(runner, true).command, "").includes(open.slice(1))]).toEqual([true, false]);
  // 도구를 쓰기 전에 묻는 훅은 앱이 물려줄 때만 단다.
  const argsOf = (runner: "claude" | "codex", hooks: string) => execFileSync("sh", ["-c", `claude() { printf '%s\\n' "$@"; }; codex() { claude "$@"; }; ${launch(runner, true).command}`], { encoding: "utf8", env: { ...process.env, MSHR_CLAUDE_HOOKS: hooks, MSHR_CODEX_HOOKS: hooks, MSHR_PROMPT_FILE: "/dev/null" } }).split("\n");
  const hooks = `{"a b": "$HOME 'x'"}`;
  for (const [runner, option] of [["claude", "--settings"], ["codex", "-c"]] as const) {
    const given = argsOf(runner, hooks);
    expect(given[given.indexOf(hooks) - 1]).toBe(option);
    expect(argsOf(runner, "")).toEqual(given.filter((_, i) => i !== given.indexOf(hooks) && i !== given.indexOf(hooks) - 1));
  }
  expect(launchOf({ command: "my-claude" }, true)).toEqual({ command: "my-claude", steps: false });
});

describe("web access of a headless agent", () => {
  afterEach(() => void vi.unstubAllEnvs());
  const show = 'echo "web=$MSHR_WEB"';
  /** user: 데스크톱 앱이 물려준 사용자의 선택. 터미널에서는 없다. */
  const seen = async (web: boolean | undefined, user: string | undefined, more: object = {}) => {
    vi.stubEnv("MSHR_WEB", user);
    store.append({ type: "plan", graph: { version: 1, runner: "show", runners: { show }, nodes: { a: { agent: "x", ...(web === undefined ? {} : { web }), ...more } } } });
    await runWorker(store, { pollMs: 20 });
    return deriveState(store.events()).nodes.get("a");
  };

  it("follows the node, and never opens what the user refused in the app", async () => {
    const rows: [web: boolean | undefined, user: string | undefined, gets: string][] = [
      [undefined, undefined, ""], [true, undefined, "1"], [false, undefined, ""],
      [undefined, "1", "1"], [true, "1", "1"], [false, "1", ""],
      [undefined, "", ""], [true, "", ""],
    ];
    for (const [web, user, gets] of rows) {
      // title은 캐시 키에 들지 않으므로 지시문을 달리해 매번 돌게 한다.
      expect([web, user, (await seen(web, user, { agent: `${web} ${user}` }))?.summary?.trim()]).toEqual([web, user, `web=${gets}`]);
    }
    expect((await seen(undefined, "", { env: { MSHR_WEB: "1" } }))?.summary?.trim()).toBe("web=");
  });

  it("runs the node again when its web access changes", async () => {
    expect((await seen(undefined, undefined))?.status).toBe("succeeded");
    expect((await seen(undefined, undefined))?.status).toBe("cached");
    expect(await seen(true, undefined)).toMatchObject({ status: "succeeded", summary: expect.stringContaining("web=1") });
  });

  it("says so at plan time when the user refused it", () => {
    const warned = () => planWarnings({ version: 1, nodes: { a: { agent: "look it up", web: true }, b: { agent: "think" } } }).filter((w) => w.message.includes("has no effect")).map((w) => w.node);
    vi.stubEnv("MSHR_WEB", undefined);
    expect(warned()).toEqual([]);
    vi.stubEnv("MSHR_WEB", "");
    expect(warned()).toEqual(["a"]);
  });
});

it("opens the folder the project shares, without changing what the cache key is made from", () => {
  const graph = { version: 1 as const, nodes: {} };
  const launch = (runner: string, away: boolean, skills?: string[]) => launchOf(resolveNodeRunner(graph, { agent: "x", runner, ...(skills ? { skills } : {}) })!, away, true).command;
  expect(launch("claude", false)).toMatch(/^claude --add-dir "\$MSHR_SHARED_DIR" -p .*Bash\(msh context:\*\)/);
  expect(launch("claude", true, ["review"])).toMatch(/^claude --add-dir "\$MSHR_DIR" "\$MSHR_SHARED_DIR" -p .*Bash\(msh context:\*\),Read\(\/\$MSHR_SKILLS_DIR/);
  expect(launch("codex", true)).toContain('--add-dir "$MSHR_SHARED_DIR" --add-dir "$MSHR_DIR"');
  expect(launch("codex", false)).toContain('--add-dir "$MSHR_SHARED_DIR" --add-dir "$MSHR_ROOT/.mshr"');
  expect(PRESET_RUNNERS.claude!.command + PRESET_RUNNERS.codex!.command).not.toContain("SHARED");
});
