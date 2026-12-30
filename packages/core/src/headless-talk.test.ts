import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claimForClient } from "./client.js";
import { runWorker } from "./engine.js";
import { applyEdits } from "./graph-edits.js";
import { buildMapData } from "./map.js";
import { hasPendingWork } from "./reshape.js";
import { answerMessage, handBack, leadMessages, readInbox, sendMessage } from "./talk.js";
import { deriveState } from "./state.js";
import { publicNodeState } from "./node-state.js";
import { Store } from "./store.js";
import type { GraphSpec } from "./types.js";
import { pollWait } from "./wait.js";

let root: string;
let store: Store;
const state = () => deriveState(store.events());
const status = (id: string) => state().nodes.get(id)!.status;
const prompt = (id: string) => readFileSync(join(store.runDir(id), "prompt.md"), "utf8");
const starts = (id: string) => store.events().filter((e) => e.type === "start" && e.id === id).length;

/** 시도마다 go 파일이 생길 때까지 돌다가 그 내용을 답으로 낸다. */
const runners = { agent: 'n=$(cat "$MSHR_NODE.n" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "$MSHR_NODE.n"; touch "$MSHR_ROOT/$MSHR_NODE.up$n"; while [ ! -f "$MSHR_ROOT/$MSHR_NODE.go$n" ]; do sleep 0.02; done; cat "$MSHR_ROOT/$MSHR_NODE.go$n"' };
const end = (id: string, attempt = 1, text = "finished\nDONE") => writeFileSync(join(root, `${id}.go${attempt}`), text);
const plan = (nodes: GraphSpec["nodes"], extra: Partial<GraphSpec> = {}) => store.append({ type: "plan", graph: { version: 1, runner: "agent", runners, nodes, ...extra } });
const until = (what: () => boolean) => expect.poll(what, { timeout: 8000, interval: 10 }).toBe(true);
/** 도는 실행의 token (프롬프트의 명령에서 읽는다). 러너가 시도 번호를 적은 뒤에 돌려준다: 그 전에 다시 실행하면 다음 시도가 같은 번호를 쓴다. */
const running = async (id: string, attempt = 1) => {
  await until(() => status(id) === "running" && starts(id) === attempt && existsSync(join(store.runDir(id), "prompt.md")) && prompt(id).includes(state().nodes.get(id)!.runToken!) && existsSync(join(root, `${id}.up${attempt}`)));
  return /msh ask lead "\.\.\." --claim (\S+) --wait/.exec(prompt(id))![1]!;
};
let worker: Promise<void>;
const start = () => (worker = runWorker(store, { pollMs: 10 }));

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mshr-headless-"));
  store = Store.init(root);
  worker = Promise.resolve();
});
afterEach(async () => {
  store.append({ type: "stop" });
  await worker;
  rmSync(root, { recursive: true, force: true });
});

describe("a headless agent while it runs", () => {
  it("asks the lead and gets the answer without ending", async () => {
    plan({ a: { agent: "A" } });
    start();
    const a = await running("a");
    const { id } = sendMessage(store, "lead", "v1 or v2?", { token: a, question: true });
    expect(pollWait(store, 0, 0)).toMatchObject({ reason: "message", messages: [{ id, from: "a", text: "v1 or v2?" }] });
    answerMessage(store, id, "v2");
    expect(readInbox(store, a).items).toMatchObject([{ kind: "answer", from: "lead", text: "v2" }]);
    end("a");
    await worker;
    expect(state().nodes.get("a")).toMatchObject({ status: "succeeded", summary: "finished", attempts: 1 });
    expect(() => sendMessage(store, "lead", "late", { token: a })).toThrow(/no longer hold/);
    expect(JSON.stringify([buildMapData(store.events()), [...state().nodes.values()].map(publicNodeState)])).not.toContain(a);
  });

  it("talks with another headless agent and with a client subagent", async () => {
    plan({ a: { agent: "A" }, b: { agent: "B" }, c: { agent: "C", runner: "host" } });
    start();
    const [a, b] = [await running("a"), await running("b")];
    const c = claimForClient(store, "codex")[0]!.claim;
    const qa = sendMessage(store, "b", "which name?", { token: a, question: true });
    expect(qa.forLead).toBe(false);
    expect(readInbox(store, b)).toMatchObject({ items: [{ id: qa.id, kind: "question", from: "a" }], working: [{ id: "a" }, { id: "c" }] });
    answerMessage(store, qa.id, "parse", b);
    expect(readInbox(store, a).items).toMatchObject([{ kind: "answer", from: "b" }]);
    const qc = sendMessage(store, "a", "done yet?", { token: c, question: true });
    end("a");
    await until(() => status("a") === "succeeded");
    // 답하지 않고 끝나면 배정과 똑같이 리드에게 넘어간다.
    expect(leadMessages(state())).toMatchObject([{ id: qc.id, from: "c", to: "a" }]);
    end("b");
    await worker;
  });

  it("starts with what was said before, and hands unread words to the lead when it ends", async () => {
    plan({ a: { agent: "A" } });
    sendMessage(store, "a", "use tabs");
    start();
    const a = await running("a");
    expect(prompt("a")).toContain("## Messages about this step\nFrom the lead: use tabs");
    expect(readInbox(store, a).items).toEqual([]);
    expect(sendMessage(store, "a", "skip the docs").headless).toEqual(["a"]);
    end("a");
    await worker;
    expect(pollWait(store, 0, 0)).toMatchObject({ reason: "message", messages: [{ from: "lead", text: "skip the docs", missedBy: ["a"] }] });
  });
});

describe("a headless agent that puts its step back", () => {
  it("starts again only after the answer, with the question, the answer and its own report", async () => {
    plan({ a: { agent: "A", retries: 1 }, down: { run: "true", needs: ["a"] } });
    start();
    const a = await running("a");
    const first = sendMessage(store, "lead", "v1 or v2?", { token: a, question: true });
    const second = sendMessage(store, "user", "blue or red?", { token: a, question: true, handBack: true });
    expect(() => sendMessage(store, "lead", "more", { token: a })).toThrow(/already put this step back/);
    end("a", 1, "wrote the parser, docs are left\nDONE");
    await worker;
    expect(status("a")).toBe("pending");
    expect(status("down")).toBe("pending");
    // 답이 오기 전에는 할 일이 없다: 워커가 끝나고, 리드에게는 idle이 아니라 이 질문을 알린다.
    expect(hasPendingWork(state(), store.events(), store)).toBe(false);
    pollWait(store, 0, 0);
    expect(pollWait(store, store.events().length, 0)).toMatchObject({ reason: "message", messages: [{ id: first.id, handedBack: true }, { id: second.id, handedBack: true }] });
    expect(buildMapData(store.events())!.nodes[0]!.segments).toMatchObject([{ kind: "run", status: "stopped" }]);
    answerMessage(store, first.id, "v2");
    await start();
    expect(starts("a")).toBe(1);
    answerMessage(store, second.id, "blue");
    start();
    await running("a", 2);
    for (const text of ["wrote the parser, docs are left", "asked: v1 or v2?\nAnswer from the lead: v2", "asked: blue or red?\nAnswer from the lead: blue"]) expect(prompt("a")).toContain(text);
    end("a", 2);
    await worker;
    expect([status("a"), status("down")]).toEqual(["succeeded", "succeeded"]);
    expect(state().nodes.get("a")!.attempts).toBe(2);
  });

  it("does not lose an answer that comes before the run has ended", async () => {
    plan({ a: { agent: "A" } });
    start();
    const { id } = sendMessage(store, "lead", "q", { token: await running("a"), question: true, handBack: true });
    answerMessage(store, id, "yes");
    end("a");
    await running("a", 2);
    expect(prompt("a")).toContain("Answer from the lead: yes");
    end("a", 2);
    await worker;
    expect(status("a")).toBe("succeeded");
  });

  it("is started again by a rerun, which drops the question", async () => {
    plan({ a: { agent: "A" } });
    start();
    const { id } = sendMessage(store, "lead", "q", { token: await running("a"), question: true, handBack: true });
    applyEdits(store, [{ op: "rerun", id: "a", note: "just use v2" }]);
    expect(() => answerMessage(store, id, "x")).toThrow(/closed/);
    await running("a", 2);
    expect(prompt("a")).toContain("just use v2");
    end("a", 2);
    await worker;
  });

  it("needs an open question, and cannot end the step with msh done", async () => {
    plan({ a: { agent: "A" } });
    start();
    const a = await running("a");
    expect(() => handBack(store, a)).toThrow(/no open question.*DONE or FAILED/);
    end("a");
    await worker;
  });

  it("keeps what an isolated run changed and says where", async () => {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
    writeFileSync(join(root, "f"), "1");
    for (const args of [["init", "-q"], ["add", "f"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]]) git(...args);
    plan({ a: { agent: "A" } }, { org: { isolation: "worktree" } });
    start();
    sendMessage(store, "lead", "q", { token: await running("a"), question: true, handBack: true });
    end("a");
    await worker;
    const commit = /kept as commit (\w+)/.exec(state().nodes.get("a")!.note!)![1]!;
    expect(git("show", "--stat", commit)).toContain("a.n");
    expect(existsSync(join(root, "a.n"))).toBe(false);
  });
});
