/**
 * worktree를 새로 만들면 리드보다 먼저 돌리는 준비 명령 (의존성 설치 등). 사용자가 프로젝트의 폴더마다 적어 둔다 (@mshr/project의 projects.ts).
 *
 * 어디까지 했는지는 리드의 기록(lead.jsonl)에 한 줄씩 남긴다. 끝났다는 줄이 없으면 다음에 리드를 띄울 때 처음부터 다시 돌린다.
 * 그래서 도중에 멈추거나 컴퓨터가 꺼져도 준비가 덜 된 채로 일을 시작하지 않는다.
 */
import { spawn } from "node:child_process";
import { closeSync, openSync, statSync, writeSync } from "node:fs";
import { basename, join } from "node:path";
import { readTailForAgent, visibleLine } from "@mshr/core";
import { settleTrees, setupOf, workDir, type Work } from "@mshr/project";
import { baseAfter, keepTrees, readLead, saveLead } from "./lead-file.js";
import { say } from "../../lib/words.js";

export const SETUP = "mshr.setup";
interface Failure { command: string; cwd: string; code: number | null; output: string }
/** due: worktree를 만들었고 아직 돌리지 않았다. */
export type Setup = { state: "due" | "done" } | { state: "running"; command: string } | { state: "failed"; failures: Failure[] };
export const setupLine = (setup: Setup): string => JSON.stringify({ type: SETUP, ...setup }) + "\n";
export const isPending = (setup: Setup | undefined): boolean => setup?.state === "due" || setup?.state === "running";

/** 명령들이 찍은 것 모두. */
const logOf = (id: string) => join(workDir(id), "setup.log");
/** 실패한 명령이 찍은 것 가운데 대화에 보일 만큼. */
const [TAIL, LINES] = [2000, 8];

/** 명령을 차례로 돌리고, 리드에게 할 말에 덧붙일 글을 준다. 하나가 실패해도 다른 폴더의 것은 돌린다. tell: 기록에 한 줄을 남긴다. */
export async function setUp(work: Work, env: NodeJS.ProcessEnv, tell: (line: string) => void): Promise<string> {
  const steps = setupOf(work);
  const path = logOf(work.id);
  const log = openSync(path, "w", 0o600);
  const failures: Failure[] = [];
  try {
    for (const { cwd, command } of steps) {
      tell(setupLine({ state: "running", command }));
      writeSync(log, `$ ${command}\n`);
      const from = statSync(path).size - 1; // 앞 줄의 줄바꿈부터: 잘린 줄로 보고 버리지 않게.
      const code = await new Promise<number | null>((done) => spawn("/bin/sh", ["-c", command], { cwd, env, stdio: ["ignore", log, log] }).once("error", () => done(null)).once("close", done));
      if (code === 0) continue;
      const lines = readTailForAgent(path, Math.min(TAIL, statSync(path).size - from)).split("\n").map(visibleLine).filter((line) => line.trim());
      failures.push({ command, cwd, code, output: lines.slice(-LINES).join("\n") });
    }
  } finally {
    closeSync(log);
  }
  await settle(work, env).catch(() => {}); // 못 해도 준비가 바꾼 파일이 이 작업의 것으로 보일 뿐이다.
  tell(setupLine(failures.length ? { state: "failed", failures } : { state: "done" }));
  if (failures.length) return failed(failures, path);
  return steps.length ? `Before you started, the app ran the user's setup command in your copy: ${steps.map(({ command }) => `\`${command}\``).join(", ")}. It worked, so do not run it again unless something turns out to be missing.` : "";
}

/** 잠금 파일처럼 준비 명령이 바꾼 것은 이 작업이 바꾼 것으로 보이지도, 사용자의 폴더에 들어가지도 않게 한다. */
async function settle(work: Work, env: NodeJS.ProcessEnv): Promise<void> {
  const trees = await settleTrees(work, env);
  const record = readLead(work.id);
  if (record) saveLead({ ...record, base: baseAfter(record, record.base, trees) });
  keepTrees(work.id, trees);
}

const failed = (failures: Failure[], path: string) => `Before you started, the app ran the user's setup command in your copy, and it failed:

${failures.map(({ command, cwd, code }) => `- \`${command}\` in ${cwd} (${endOf(code)})`).join("\n")}

The output is in ${path}. Get the copy working before you rely on builds or tests. If the command itself is wrong, say so in your report: the user can change it in the project.`;

const endOf = (code: number | null, stopped = "stopped") => (code === null ? stopped : `exit ${code}`);

/** 사용자에게 보일 말. */
export const failureText = (failures: Failure[]): string => [say("The setup command failed. The lead was told to look into it."),
  ...failures.map(({ command, cwd, code, output }) => `\`\`\`\n${basename(cwd)} $ ${command}\n${output ? `${output}\n` : ""}(${endOf(code, say("stopped"))})\n\`\`\``)].join("\n\n");
