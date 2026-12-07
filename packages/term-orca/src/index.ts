import { commandLine, findField, parseJson, runTool, type TerminalAdapter } from "@mshr/core";

// Orca (macOS, Windows, Linux): https://orca.dev/docs/cli/reference
// 멤버마다 Orca 터미널 하나. Orca 앱이 실행 중이어야 한다 (orca status --json).
// create는 env 옵션이 없어 cwd와 env를 명령줄에 담는다. 바이너리 경로는 MSHR_ORCA_BIN.
//
// 검증 상태: 설치된 Orca 1.4.278의 `--help` 출력(docs/orca-probe/help.txt, subcommands.txt)과 대조했고,
// create가 selector_not_found로 실패하는 것은 실제로 확인했다 (다른 명령은 아직 실제 실행 전).
// 확인된 것:
//   - `terminal create [--worktree <selector>] [--title] [--command] [--keep-open] [--json]`.
//     orchestration worker 안에서 실행하면 worker가 닫힐 때 터미널도 닫히므로 --keep-open을 붙인다.
//   - Orca에 등록된 worktree/repo만 selector로 받는다. mshr 멤버 폴더(임시 폴더, mshr worktree)는 대개 미등록이라
//     `--worktree path:<cwd>`가 error.code=selector_not_found로 실패한다. 그러면 `--worktree active`로 다시 시도한다
//     (명령줄이 먼저 cd <cwd>를 하므로 셸은 그래도 cwd에서 돈다). MSHR_ORCA_WORKTREE가 있으면 그 selector 하나만 쓴다.
//     Orca에 repo/폴더를 등록하지는 않는다 (사용자 설정을 바꾸므로).
//   - --json 응답은 봉투 {"id","ok","result"|"error"}다. 최상위 id는 요청 ID라 핸들이 아니므로 result 안에서만 찾는다.
//     ok=false이거나 종료 코드가 0이 아니면 오류로 본다 (실패 JSON이 stdout에 올 수 있어 stdout/stderr 모두 본다).
//   - `terminal show|read|close --terminal <handle>`, `terminal send --terminal <handle> --text <t> --enter`.
//   - `terminal read --screen`은 렌더된 현재 화면 (기본은 이스케이프를 뺀 누적 스트림). `--limit <n>`은 --screen과 함께 쓸 때의
//     동작이 말이 없어 어댑터가 직접 자른다.
//   - read/show의 필드는 result.terminal 아래 handle, status(running|exited|unknown), tail(출력 줄 배열). alive는 status로 판단한다.
//   - 실제 실행으로 확인: close 뒤에도 `show`는 ok:true로 result.terminal={handle,orphaned:true,connected:false,writable:false,
//     exitCause:{kind:"operator_close"},preview,title,...}를 돌려주고 status는 없다. 그래서 alive는 orphaned, connected=false,
//     exitCause, status=exited 중 하나라도 있으면 false다. read는 tail이 없으면 result.terminal.preview를 쓴다.
//   - 탭 제목은 --title 값이 아니라 셸/명령줄 제목("cd")으로 덮어써질 수 있다 (--title은 보장되지 않는다).
//   - 핸들은 런타임이 발급한 값이라 Orca 재시작 뒤엔 낡을 수 있다.
// help가 말하지 않아 추측으로 둔 것 (실제 Orca에서 확인 필요):
//   - create 성공 응답에서 핸들의 위치. result 안을 handle|terminal|terminalId|id 순으로 깊이 우선 탐색한다 (show/read가 result.terminal.handle이라 같은 모양으로 짐작).
//   - 없어진 터미널에서 `show`가 오류로 끝나는지, status로 알리는지. 오류와 status=exited 모두 alive=false로 처리한다.
//   - `--command`를 셸 문자열로 실행하는지. `cd … && env … cmd` 형태를 그대로 넘긴다.
//   - 화면이 tail 배열로 오는지. tail이 없으면 text|screen|content|output 문자열을 찾는다.

const bin = () => process.env.MSHR_ORCA_BIN ?? "orca";
const HANDLE = ["handle", "terminal", "terminalId", "id"];

class OrcaError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

/** 봉투 {"id","ok","result"|"error"}를 풀어 result를 돌려준다. 실패(종료 코드, ok=false)는 OrcaError. */
function orca(args: string[]): unknown {
  let raw: string;
  try {
    raw = runTool(bin(), [...args, "--json"]);
  } catch (err) {
    const e = err as { stdout?: unknown; stderr?: unknown; message?: string };
    const text = [e.stdout, e.stderr].map((x) => (x == null ? "" : String(x))).join("\n");
    throw new OrcaError(`${e.message ?? "orca failed"} ${text}`.trim(), /selector_not_found/.test(text) ? "selector_not_found" : undefined);
  }
  const env = parseJson(raw) as { ok?: boolean; result?: unknown; error?: { code?: string } } | undefined;
  if (env && env.ok === false) throw new OrcaError(`orca error: ${JSON.stringify(env.error)}`, env.error?.code);
  return env && typeof env === "object" && "result" in env ? env.result : env;
}

/** 응답 어디에 있든 `tail` (문자열 배열 또는 문자열)을 찾아 줄바꿈으로 잇는다. */
function findTail(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    for (const x of value) {
      const r = findTail(x);
      if (r !== undefined) return r;
    }
  } else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (Array.isArray(o.tail) && o.tail.every((x) => typeof x === "string")) return o.tail.join("\n");
    if (typeof o.tail === "string") return o.tail;
    for (const x of Object.values(o)) {
      const r = findTail(x);
      if (r !== undefined) return r;
    }
  }
  return undefined;
}

const adapter: TerminalAdapter = {
  name: "orca",
  spawn({ name, cwd, command, env, unsetEnv }) {
    const forced = process.env.MSHR_ORCA_WORKTREE;
    const selectors = forced ? [forced] : [`path:${cwd}`, "active"];
    const rest = ["--title", name, "--command", commandLine({ cwd, env, unsetEnv, command }), "--keep-open"];
    let out: unknown;
    for (const [i, selector] of selectors.entries()) {
      try {
        out = orca(["terminal", "create", "--worktree", selector, ...rest]);
        break;
      } catch (err) {
        if (!(err instanceof OrcaError) || err.code !== "selector_not_found" || i === selectors.length - 1) throw err;
      }
    }
    const handle = findField(out, HANDLE);
    if (!handle) throw new Error(`orca terminal create did not return a terminal handle for ${name}`);
    return handle;
  },
  send(target, text) {
    orca(["terminal", "send", "--terminal", target, "--text", text, "--enter"]);
  },
  read(target, lines = 200) {
    const out = orca(["terminal", "read", "--terminal", target, "--screen"]);
    const text = findTail(out) ?? findField(out, ["text", "screen", "content", "output", "preview"]) ?? "";
    return text.split("\n").slice(-lines).join("\n");
  },
  alive(target) {
    try {
      const out = orca(["terminal", "show", "--terminal", target]);
      const t = ((out as { terminal?: unknown } | undefined)?.terminal ?? out) as Record<string, unknown> | undefined;
      if (!t || typeof t !== "object") return false;
      // 닫힌 터미널도 show가 ok:true로 돌려준다 (orphaned:true, connected:false, exitCause 있음). 연결된 터미널만 살아 있다.
      if (t.orphaned === true || t.connected === false || t.exitCause != null) return false;
      return !(typeof t.status === "string" && /exit|dead|closed/i.test(t.status));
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
