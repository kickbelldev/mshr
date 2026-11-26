import { commandLine, findField, parseJson, runTool, type TerminalAdapter } from "@mshr/core";

// Orca (macOS, Windows, Linux): https://orca.dev/docs/cli/reference
// 멤버마다 Orca 터미널 하나. Orca 앱이 실행 중이어야 한다 (orca status --json).
// create는 env 옵션이 없어 cwd와 env를 명령줄에 담는다. 바이너리 경로는 MSHR_ORCA_BIN.

const bin = () => process.env.MSHR_ORCA_BIN ?? "orca";
const orca = (args: string[]) => parseJson(runTool(bin(), [...args, "--json"]));
const HANDLE = ["handle", "terminal", "terminalId", "id"];

const adapter: TerminalAdapter = {
  name: "orca",
  spawn({ name, cwd, command, env }) {
    const out = orca(["terminal", "create", "--worktree", `path:${cwd}`, "--title", name, "--command", commandLine({ cwd, env, command })]);
    const handle = findField(out, HANDLE);
    if (!handle) throw new Error(`orca terminal create did not return a terminal handle for ${name}`);
    return handle;
  },
  send(target, text) {
    orca(["terminal", "send", "--terminal", target, "--text", text, "--enter"]);
  },
  read(target) {
    const out = orca(["terminal", "read", "--terminal", target, "--screen"]);
    return findField(out, ["text", "screen", "content", "output"]) ?? "";
  },
  alive(target) {
    try {
      const out = orca(["terminal", "show", "--terminal", target]);
      const status = findField(out, ["status", "state"]);
      return !(status && /exit|dead|closed/i.test(status));
    } catch {
      return false;
    }
  },
  close(target) {
    try {
      orca(["terminal", "close", "--terminal", target]);
    } catch {
      // 이미 없음
    }
  },
  attachHint() {
    return "open Orca (each member is a terminal named after it)";
  },
};

export default adapter;
