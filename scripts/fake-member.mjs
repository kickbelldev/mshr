#!/usr/bin/env node
// 각본대로 움직이는 멤버. LLM 없이 조직 신호를 실제 경로(터미널 어댑터, msh work, msh wait)로 시험할 때 쓴다.
// msh members up --agent "node scripts/fake-member.mjs" 로 띄운다. 노드 지시문 안의 각본을 따른다:
//   FAKE: ask=<role>:<question>; write=<path>; sleep=<sec>
// 각 동작은 적힌 순서대로 한다. ask는 msh ask --wait로 답을 기다린다 (그동안 자기 노드를 쥐고 있다).
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const name = process.env.MSHR_MEMBER;
const root = process.env.MSHR_ROOT ?? process.cwd();
if (!name) throw new Error("MSHR_MEMBER is not set (start me with msh members up)");
const log = (line) => {
  const text = `${new Date().toISOString()} ${name} ${line}\n`;
  process.stdout.write(text);
  appendFileSync(join(root, ".mshr", "fake-members.log"), text);
};
const msh = (...args) => execFileSync("msh", args, { encoding: "utf8", cwd: process.cwd() });
const sleep = (s) => execFileSync("sleep", [String(s)]);

log("started");
for (;;) {
  let out;
  try {
    out = msh("work", "--as", name, "--timeout", "5");
  } catch (e) {
    log(`msh work failed: ${e.message.split("\n")[0]}`);
    sleep(1);
    continue;
  }
  const id = out.match(/^node: (\S+)/m)?.[1];
  if (!id) {
    sleep(1); // 일이 없으면 잠깐 쉬고 다시 묻는다 (msh가 보내는 깨우기 글은 읽지 않는다)
    continue;
  }
  const instruction = out.match(/^instruction: (.*)$/m)?.[1] ?? "";
  log(`took ${id}`);
  const script = instruction.match(/FAKE:(.*)$/)?.[1] ?? "";
  const answers = [];
  for (const step of script.split(";").map((s) => s.trim()).filter(Boolean)) {
    const [verb, ...restParts] = step.split("=");
    const arg = restParts.join("=");
    if (verb === "ask") {
      const [role, ...q] = arg.split(":");
      log(`asks ${role}: ${q.join(":")}`);
      const reply = msh("ask", "--role", role, q.join(":"), "--as", name, "--wait", "--timeout", "120");
      answers.push(reply.trim().split("\n").at(-1));
      log(`got answer: ${answers.at(-1)}`);
    } else if (verb === "write") {
      const file = join(process.cwd(), arg);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `// written by ${name} for ${id}\n`);
      log(`wrote ${arg}`);
    } else if (verb === "sleep") {
      sleep(Number(arg));
    }
  }
  // 질문 노드: 지시문에 각본이 없으니 바로 답한다.
  const summary = instruction.startsWith("Question from") ? `answer from ${name}` : `done by ${name}${answers.length ? ` using ${answers.join(" / ")}` : ""}`;
  msh("done", id, "--summary", summary);
  log(`done ${id}`);
}
