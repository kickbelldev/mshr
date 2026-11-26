import { findField, parseJson, runTool, type TerminalAdapter } from "@mshr/core";

// herdr (macOS, Linux): https://herdr.dev/docs/cli-reference/
// 멤버마다 탭 하나. tab create가 cwd와 env를 받고, pane run이 텍스트와 Enter를 한 번에 보낸다.
// herdr가 실행 중이어야 한다 (herdr 서버). 바이너리 경로는 MSHR_HERDR_BIN으로 바꿀 수 있다.

const bin = () => process.env.MSHR_HERDR_BIN ?? "herdr";
const herdr = (args: string[]) => runTool(bin(), args);

const adapter: TerminalAdapter = {
  name: "herdr",
  spawn({ name, cwd, command, env }) {
    const envArgs = Object.entries(env).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
    const out = parseJson(herdr(["tab", "create", "--cwd", cwd, ...envArgs]));
    const pane = findField(out, ["pane_id"]);
    if (!pane) throw new Error(`herdr tab create did not return a pane id for ${name}`);
    herdr(["pane", "run", pane, command]);
    return pane;
  },
  send(target, text) {
    herdr(["pane", "run", target, text]);
  },
  read(target, lines = 200) {
    return herdr(["pane", "read", target, "--source", "recent", "--lines", String(lines), "--format", "text"]);
  },
  alive(target) {
    try {
      herdr(["pane", "get", target]);
      return true;
    } catch {
      return false;
    }
  },
  close(target) {
    try {
      herdr(["pane", "close", target]);
    } catch {
      // 이미 없음
    }
  },
  attachHint() {
    return "open herdr (each member is a tab)";
  },
};

export default adapter;
