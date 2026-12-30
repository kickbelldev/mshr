import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { LeadLog, turnLine } from "./log.js";

let dir: string, path: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "lead-log-")); path = join(dir, "lead.jsonl"); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const line = (event: object) => JSON.stringify({ session_id: "s", ...event }) + "\n";
const says = (text: string) => line({ type: "assistant", message: { content: [{ type: "text", text }] } });
const ends = (result: string, is_error = false) => line({ type: "result", is_error, result });
/** 도구가 낸 긴 글. 앱은 쓰지 않는다. */
const long = (n: number) => Array.from({ length: n }, (_, i) => line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: `t${i}`, content: "긴 글 ".repeat(3000) }] } })).join("");
const open = () => new LeadLog(path, "claude");
/** 끝만 읽고 안 것과, 처음부터 다 읽고 안 것. */
const both = () => {
  const [short, full] = [open().latest(false), open().whole()];
  const told = (log: typeof short) => ({ said: log.said(false), ended: log.last("ended") });
  return [told(short), told(full)];
};

it.each([
  ["ended with a report", () => turnLine("해 줘") + long(20) + says("거의 다 했어요") + ends("다 했어요")],
  ["ended with an error", () => turnLine("해 줘") + long(20) + ends("한도에 닿았어요", true)],
  ["ended without a word, long after the last thing it said", () => turnLine("해 줘") + says("시작할게요") + long(40) + ends("")],
  ["was killed in the middle", () => turnLine("해 줘") + ends("첫 보고") + turnLine("더 해 줘") + says("보고 있어요") + long(40)],
  ["died before it said anything", () => turnLine("해 줘") + long(20) + ends("첫 보고") + turnLine("더 해 줘") + "claude: unknown option\n"],
  ["has one line longer than what is read first", () => turnLine("해 줘") + ends("첫 보고") + turnLine("또") + says("긴 말 ".repeat(20_000))],
  ["never started", () => ""],
])("tells the last turn of a lead that %s from the end of its log", (_, log) => {
  writeFileSync(path, log());
  const [short, full] = both();
  expect(short).toEqual(full);
});

it("notices what is added later, and reads the whole talk when asked", () => {
  writeFileSync(path, turnLine("해 줘") + long(20) + ends("다 했어요"));
  const log = open();
  expect(log.latest(false).said(false)).toBe("다 했어요");
  appendFileSync(path, turnLine("더 해 줘") + ends("더 했어요"));
  expect(log.latest(false).said(false)).toBe("더 했어요");
  expect(log.whole().talk().map(({ text }) => text)).toEqual(["해 줘", "다 했어요", "더 해 줘", "더 했어요"]);
  appendFileSync(path, turnLine("하나 더"));
  expect(log.latest(true).said(true)).toBeUndefined();
  expect(log.whole().talk().at(-1)).toEqual({ mine: true, text: "하나 더" });
});
