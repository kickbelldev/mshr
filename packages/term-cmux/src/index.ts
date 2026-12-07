import { execFileSync } from "node:child_process";
import { commandLine, runTool, type TerminalAdapter } from "@mshr/core";

// cmux (macOS): https://cmux.com/docs, `cmux <command> --help`
// 멤버마다 split 하나. cmux CLI 0.65.2 기준:
// - new-split <dir> --command <text>: 새 split의 대화형 셸에 텍스트와 Enter를 넣는다. --cwd/env는 없어서
//   명령줄 자체에 cd와 env를 담는다. 명령이 끝나도 셸은 살아 있다.
// - 출력은 기본이 short ref. 실측: "OK surface:1000000001 workspace:1000000000"
//   (--id-format both면 "OK surface:N (UUID) workspace:N (UUID)"). ref는 앱이 켜져 있는 동안 고정이라 ref를 쓴다.
//   이 ref로 send/read-screen/close-surface를 겨눈다.
// - --focus false: 멤버 split이 사람이 쓰던 터미널의 포커스를 가져가지 않게 한다 (0.65.2 기본도 유지지만 명시).
// - 닫힌 surface의 read-screen은 "Error: not_found: Surface not found ..."와 exit 1 → alive=false.
// - send --paste: 텍스트를 그대로 붙여 넣는다 (\n 해석 없음). Enter는 send-key enter로 따로 보낸다.
// - close-surface --force: 살아 있는 프로세스가 있어도 닫는다.
// 소켓 접근 모드가 cmuxOnly(기본)면 cmux 안에서 시작된 프로세스만 연결된다. 밖에서 쓰려면
// password 모드와 CMUX_SOCKET_PASSWORD가 필요하다.
// 환경 변수: MSHR_CMUX_BIN (바이너리 경로), MSHR_CMUX_WORKSPACE (split을 만들 workspace, 기본은 cmux가 정함),
// MSHR_CMUX_DIRECTION (left|right|up|down, 기본 right).

const bin = () => process.env.MSHR_CMUX_BIN ?? "cmux";
function cmux(args: string[]): string {
  try {
    return runTool(bin(), args);
  } catch (e) {
    const err = `${(e as { stderr?: string }).stderr ?? ""}${(e as Error).message}`;
    // 기본 소켓 모드(cmuxOnly)에서는 cmux 밖에서 시작된 msh가 연결하지 못한다.
    if (/access denied|액세스 거부|only processes started inside cmux|cmux 내부/i.test(err)) {
      throw new Error(
        "cmux refused the connection: by default only processes started inside cmux may control it. " +
          "Run msh (and the lead agent) from a cmux terminal, or set cmux's socket mode to password and export CMUX_SOCKET_PASSWORD.",
      );
    }
    throw e;
  }
}

const SURFACE_REF = /\bsurface:\d+\b/;
const UUID = /\b[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\b/i;

/** new-split 출력에서 새 surface를 찾는다. 기본 출력은 ref ("OK surface:7 ..."), UUID만 있으면 그것을 쓴다. */
export function parseSurface(out: string): string | undefined {
  return out.match(SURFACE_REF)?.[0] ?? out.match(UUID)?.[0];
}

const workspaceArgs = (): string[] => {
  const ws = process.env.MSHR_CMUX_WORKSPACE;
  return ws ? ["--workspace", ws] : [];
};

const adapter: TerminalAdapter = {
  name: "cmux",
  spawn({ name, cwd, command, env, unsetEnv }) {
    const direction = process.env.MSHR_CMUX_DIRECTION ?? "right";
    const out = cmux(["new-split", direction, ...workspaceArgs(), "--focus", "false", "--command", commandLine({ cwd, env, unsetEnv, command })]);
    const surface = parseSurface(out);
    if (!surface) throw new Error(`cmux new-split did not print a surface for ${name}: ${out.trim()}`);
    return surface;
  },
  send(target, text) {
    // --paste: 텍스트를 그대로 넣는다. 타이핑 모드는 \n을 Enter로 바꾼다.
    cmux(["send", "--surface", target, "--paste", text]);
    // 같은 순간에 Enter를 보내면 일부 TUI가 붙여넣기 안의 줄바꿈으로 받는다 (tmux 어댑터와 같은 이유).
    execFileSync("sleep", ["0.3"]);
    cmux(["send-key", "--surface", target, "enter"]);
  },
  read(target, lines = 200) {
    return cmux(["read-screen", "--surface", target, "--lines", String(lines)]);
  },
  alive(target) {
    try {
      cmux(["read-screen", "--surface", target, "--lines", "1"]);
      return true;
    } catch {
      return false;
    }
  },
  close(target) {
    try {
      cmux(["close-surface", "--surface", target, "--force"]);
    } catch {
      // 이미 없음
    }
  },
  attachHint() {
    return "look at the cmux window (each member is a split)";
  },
};

export default adapter;
