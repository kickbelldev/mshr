import { commandLine, findField, parseJson, runTool, type TerminalAdapter } from "@mshr/core";

// Orca (macOS, Windows, Linux): https://orca.dev/docs/cli/reference
// 멤버마다 Orca 터미널 하나. Orca 앱이 실행 중이어야 한다 (orca status --json).
// create는 env 옵션이 없어 cwd와 env를 명령줄에 담는다. 바이너리 경로는 MSHR_ORCA_BIN.
//
// 검증 상태: 이 Mac에는 Orca가 없어 실제 CLI로 돌려 보지 못했다. 공개 CLI 레퍼런스(docs/orca-probe/cli-reference.html)와만 대조했다.
// 레퍼런스로 확인된 것: `terminal create --worktree <selector> --title --command --json`
//   (selector는 active|current|path:<절대경로>|id:|branch:|issue:), `terminal show|read|close --terminal <handle> --json`,
//   `terminal send --terminal <handle> --text <t> --enter --json`, `terminal read --screen` (현재 렌더된 화면. 기본은 이스케이프를 뺀 누적 스트림이고,
//   --screen과 --cursor는 함께 못 쓴다. 응답의 source는 stream|screen|screen-unavailable), 핸들은 런타임 범위라 Orca 재시작 뒤엔 낡을 수 있다.
// 레퍼런스가 말하지 않아 추측으로 둔 것 (실제 Orca에서 확인 필요):
//   - create/show/read 응답 JSON의 필드 이름. 핸들은 handle|terminal|terminalId|id, 화면은 text|screen|content|output, 상태는 status|state 중에서 찾는다.
//   - 없어졌거나 끝난 터미널에서 `show`가 오류로 끝나는지, 상태 문자열로 알리는지. 둘 다 alive=false로 처리한다.
//   - `read`에는 줄 수 옵션이 없어 마지막 lines줄은 어댑터가 잘라 낸다.
//   - `--command`를 셸 문자열로 실행하는지. `cd … && env … cmd` 형태를 그대로 넘긴다.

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
  read(target, lines = 200) {
    const out = orca(["terminal", "read", "--terminal", target, "--screen"]);
    const text = findField(out, ["text", "screen", "content", "output"]) ?? "";
    return text.split("\n").slice(-lines).join("\n");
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
