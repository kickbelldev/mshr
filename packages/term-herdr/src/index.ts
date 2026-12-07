import { randomBytes } from "node:crypto";
import { commandLine, findField, parseJson, runTool, type SessionStatus, type TerminalAdapter } from "@mshr/core";

// herdr (herdr-core 0.1.22의 `hc` CLI): `hc <command> --help`
// 멤버마다 백그라운드 터미널 하나. hc 0.1.22 기준:
// - run --bg --json: 터미널을 시작하고 바로 돌아온다. JSON의 address(t3b 같은 주소)로 이후 명령을 겨눈다.
//   --name은 라이브 터미널 사이에서 유일해야 하고 1-32자의 a-z 0-9 - _ 만 된다. --cwd는 있지만 env 옵션은 없어서
//   `sh -c "cd … && env … 명령"`으로 감싼다. --no-parent로 msh를 띄운 터미널의 자식이 되지 않게 한다.
// - send <t> <text>: 텍스트를 붙여 넣고 Enter까지 누른다.
// - read --json --lines N <t>: 화면과 그 위의 N줄 기록. JSON의 text에 담긴다.
// - get --json <t>: state가 live면 살아 있고, kill 뒤에는 finished다. rm 뒤에는 not_found (exit 3).
// - kill <t> 다음 rm <t>: 끝난 터미널만 rm으로 지울 수 있다.
// 주의: read/kill/rm/get은 대상을 생략하면 hc가 알아서 터미널을 고른다. 이 머신에서는 사용자 자신의 터미널도
// hc 안에 있으므로 모든 호출에 우리가 만든 대상을 명시하고, 만들지 않은 터미널은 건드리지 않는다.
// 환경 변수: MSHR_HERDR_BIN (바이너리 경로, 기본 hc).

const bin = () => process.env.MSHR_HERDR_BIN ?? "hc";
const hc = (args: string[]) => runTool(bin(), args);

/** hc --name 규칙(1-32자, a-z 0-9 - _)에 맞는 유일한 이름. 같은 이름의 라이브 터미널과 겹치지 않게 접미사를 붙인다. */
export function hcName(name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "mshr";
  return `${base}-${randomBytes(3).toString("hex")}`;
}

/** herdr Status 레코드를 msh 세션 상태로. blocked는 사람의 답을 기다리는 것 (kind: permission, question, auth). */
// 실측 (docs/herdr-probe/status-live.txt): 시작 직후 null, 진행 중 {state:"working", msg?}, 턴이 끝나면 {state:"done"},
// 폴더 신뢰 질문에서 {state:"blocked", kind:"permission", msg:"trust this folder"}. idle/error는 이번엔 안 보였다.
export function herdrStatus(st: unknown): SessionStatus | undefined {
  if (!st || typeof st !== "object") return undefined;
  const { state, kind, msg } = st as { state?: string; kind?: string | null; msg?: string };
  switch (state) {
    case "working":
      return { state: "working" };
    case "idle":
    case "done":
    case "error":
      return { state: "idle" };
    case "blocked":
      return { state: "waiting", detail: [kind, msg].filter(Boolean).join(": ") || "blocked" };
    default:
      return undefined;
  }
}

const adapter: TerminalAdapter = {
  name: "herdr",
  spawn({ name, cwd, command, env, unsetEnv }) {
    const unique = hcName(name);
    const out = hc([
      "run",
      "--bg",
      "--json",
      "--name",
      unique,
      "--cwd",
      cwd,
      "--no-parent",
      "--",
      "sh",
      "-c",
      commandLine({ cwd, env, unsetEnv, command }),
    ]);
    return findField(parseJson(out), ["address"]) ?? unique;
  },
  send(target, text) {
    // hc send는 붙여 넣기와 Enter를 한 번에 한다.
    hc(["send", "--json", "--", target, text]);
  },
  read(target, lines = 200) {
    const out = hc(["read", "--json", "--lines", String(lines), target]);
    return findField(parseJson(out), ["text"]) ?? out;
  },
  alive(target) {
    try {
      return findField(parseJson(hc(["get", "--json", target])), ["state"]) === "live";
    } catch {
      return false;
    }
  },
  status(target) {
    // 프로그램이 herdr에 상태를 알려 줄 때만 (Terminal.status: idle, working, done, blocked, error). 없으면 msh가 화면으로 짐작한다.
    let t: unknown;
    try {
      t = parseJson(hc(["get", "--json", target]));
    } catch {
      return { state: "exited" };
    }
    if (findField(t, ["state"]) === "finished") return { state: "exited" };
    return herdrStatus((t as { status?: unknown } | undefined)?.status);
  },
  close(target) {
    // kill 뒤에야 rm이 된다. 이미 없거나 끝났으면 오류를 무시한다.
    try {
      hc(["kill", "--json", target]);
    } catch {
      // 이미 없음
    }
    try {
      hc(["rm", "--json", target]);
    } catch {
      // 이미 없음
    }
  },
  attachHint() {
    return "hc ls, then hc attach <address> (ctrl+\\ detaches)";
  },
};

export default adapter;
