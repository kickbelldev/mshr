/** msh mcp와 말하는 길. 서버가 죽으면 기다리던 요청을 실패로 끝내고 다음 요청에서 다시 띄운다. */
import { spawn, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { say } from "./words.js";

const TIMEOUT = 45_000;

/** msh: 앱이 싣는 msh.mjs의 자리. call: 도구 하나를 부른다. rest: 한동안 부를 일이 없으면 서버를 끝낸다. 다음에 부르면 다시 뜬다. */
export function connect(msh: string): { call: (name: string, args: object) => Promise<unknown>; rest: () => void } {
  let child: ChildProcess | undefined;
  let seq = 0;
  const pending = new Map<number, { done: (v: unknown) => void; fail: (e: Error) => void }>();
  const start = () => {
    const now = spawn(process.execPath, [msh, "mcp"], { stdio: ["pipe", "pipe", "inherit"] });
    const gone = (why: string) => {
      if (child !== now) return;
      child = undefined;
      for (const { fail } of pending.values()) fail(new Error(why));
      pending.clear();
    };
    now.on("error", (e) => gone(e.message));
    now.on("exit", (code) => gone(say("msh mcp stopped (exit {code})", { code: String(code) })));
    now.stdin.on("error", () => {});
    createInterface({ input: now.stdout }).on("line", (line) => {
      const { id, result, error } = JSON.parse(line) as { id: number; result?: unknown; error?: { message: string } };
      const waiting = pending.get(id);
      pending.delete(id);
      if (error) waiting?.fail(new Error(error.message));
      else waiting?.done(result);
    });
    return now;
  };
  const call = (name: string, args: object) => new Promise<unknown>((done, fail) => {
    child ??= start();
    const id = ++seq;
    const timer = setTimeout(() => pending.delete(id) && fail(new Error(say("msh did not answer"))), TIMEOUT);
    pending.set(id, { done: (v) => (clearTimeout(timer), done(v)), fail: (e) => (clearTimeout(timer), fail(e)) });
    child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) + "\n");
  });
  const rest = () => {
    if (pending.size) return;
    child?.stdin!.end();
    child = undefined;
  };
  return { call, rest };
}
