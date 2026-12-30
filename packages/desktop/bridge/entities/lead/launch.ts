/**
 * 준비 명령이 남아 있을 때 리드를 대신 띄우는 프로그램. 앱과 따로 돌아서, 준비하는 동안 앱을 닫아도 이어서 리드가 시작한다.
 *
 *   node bridge.mjs --lead <작업 id> <에이전트> <인자…>
 *   표준 입력: 리드에게 시킬 말. 표준 출력: 작업의 lead.jsonl.
 */
import { spawn } from "node:child_process";
import { text } from "node:stream/consumers";
import { readWork } from "@mshr/project";
import { setUp } from "./setup.js";
import { say, speakIn } from "../../lib/words.js";

export async function runLead([id, agent, ...args]: string[]): Promise<void> {
  const prompt = await text(process.stdin);
  const work = readWork(id!);
  // 준비 명령은 사용자가 터미널에서 돌릴 때와 같은 환경에서 돈다.
  const { MSHR_GRAPH: _, MSHR_DESKTOP: __, MSHR_LANGUAGE: language, ...env } = process.env;
  speakIn(language);
  const note = work && await setUp(work, env, (line) => process.stdout.write(line));
  const child = spawn(agent!, args, { stdio: ["pipe", "inherit", "inherit"] });
  child.once("error", (error) => {
    console.log(say("Could not start {agent}: {why}", { agent: agent!, why: error.message }));
    process.exitCode = 1;
  });
  child.once("exit", (code) => { process.exitCode = code ?? 1; });
  child.stdin!.on("error", () => {});
  child.stdin!.end([prompt, note].filter(Boolean).join("\n\n"));
}
