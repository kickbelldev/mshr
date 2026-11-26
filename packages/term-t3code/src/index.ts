import { readFileSync } from "node:fs";
import { findField, parseJson, runTool, type TerminalAdapter } from "@mshr/core";

// T3 Code (https://github.com/pingdotgg/t3code): 터미널이 아니라 로컬 서버(`t3` / `t3 serve`, 기본 포트 3773)가
// 스레드 안에서 에이전트(Claude, Codex ...)를 돌린다. 멤버 하나 = 스레드 하나. 사용하는 실제 CLI (소스 기준, 미설치라 실행은 못 해 봄):
// - t3 project add <path>            : cwd를 프로젝트로 등록. 이미 있으면 오류가 나므로 실패는 무시한다.
// - t3 thread start <project> <message> --title <t> [--provider <id> --model <slug>] --json
//                                    : 스레드를 만들고 첫 메시지로 바로 실행. stdout JSON {threadId, projectId, runId}.
//                                      <project>는 프로젝트 id 또는 프로젝트 폴더 안의 경로(가장 깊은 프로젝트).
// - t3 thread send <thread> <message> --json : 메시지를 큐에 넣고 바로 돌아온다 (--wait를 주지 않음). 바쁜 스레드는 다음 턴으로 받는다.
// - t3 thread show <thread> --messages N [--json] : 상태 줄(`<id>  <status>  <provider>/<model>`, 답변 대기 중이면
//                                      "Waiting for N answer(s)."), 최근 메시지 N개. --json은 {thread:{status,pendingRequestCount,...},messages,error}.
// - t3 thread list [--project <p>]   : `<id>  <status>  <title>` (어댑터는 쓰지 않음).
// 환경 변수: MSHR_T3_BIN (바이너리 경로, 기본 t3), MSHR_T3_PROVIDER (provider 인스턴스 id 강제), MSHR_T3_MODEL (모델 slug 강제),
// MSHR_T3_PROJECT (프로젝트 id 지정: project add를 건너뛰고 이 프로젝트에 스레드를 만든다), MSHR_T3_BASE_DIR (--base-dir).
//
// 멤버 env: 스레드의 에이전트는 t3 서버가 띄우는 프로세스라서 spawn의 env(MSHR_MEMBER, MSHR_GROUP 등)를 전달할 길이 없다.
// 첫 메시지로 쓰이는 env.MSHR_BOOT_FILE의 내용만 전달된다 (파일 경로가 아니라 내용). 따라서 에이전트 안에서 $MSHR_MEMBER를 읽는
// 지침은 동작하지 않는다 — 필요한 값은 부트 파일 본문에 들어 있어야 한다.
//
// 터미널 모양 인터페이스와 맞지 않는 곳:
// 1. command는 실행되지 않는다. 에이전트 종류(claude/codex)와 --model만 읽고 나머지 인자·셸 치환은 버린다.
//    provider는 모델과 함께만 지정할 수 있어서(--provider는 --model 필요), 모델을 알 수 없으면 둘 다 생략하고 프로젝트 기본 모델을 쓴다.
//    provider 인스턴스 id는 설정마다 다를 수 있어 claude/codex 매핑은 추정이다.
// 2. 서버가 떠 있어야 한다. 없으면 "No running T3 Code server" 오류가 난다.
// 3. 프로젝트 해석: cwd를 project add 하므로 git worktree도 자기 경로로 쓰인다. 프로젝트가 계속 쌓인다.
// 4. send는 항상 큐잉이라 진행 중인 턴을 끊지 않는다. Esc나 Ctrl-C 같은 키 입력은 없다.
// 5. read는 화면이 아니라 상태 줄과 최근 메시지(최대 200개)의 텍스트다. 스크롤백 줄 수가 아니라 메시지 수로 가져온 뒤 마지막 lines줄을 자른다.
// 6. alive는 "스레드가 존재하고 보관/삭제되지 않음"이다. 에이전트가 답을 끝내고 idle이어도 true. 프로세스 종료를 알 수 없다.
//    run이 failed/interrupted면 show 상태로 알 수 있으나 alive는 여전히 true.
// 7. close: CLI에 thread stop/archive가 없다 → 아무것도 하지 않는다 (스레드와 진행 중인 run은 T3 Code에서 직접 정리).
// 8. 승인 요청(pendingRequestCount > 0)은 read에 "Waiting for N answer(s)."로만 보이고, send로 답할 수 없다. T3 Code 화면에서 응답해야 한다.
// 9. attachHint: tmux attach 같은 것이 없고 T3 Code 웹/데스크톱 앱에서 본다.

const bin = () => process.env.MSHR_T3_BIN ?? "t3";
const baseDirArgs = (): string[] => (process.env.MSHR_T3_BASE_DIR ? ["--base-dir", process.env.MSHR_T3_BASE_DIR] : []);

function t3(args: string[]): string {
  try {
    return runTool(bin(), [...args, ...baseDirArgs()]);
  } catch (e) {
    const err = `${(e as { stderr?: string }).stderr ?? ""}${(e as Error).message}`;
    if (/No running T3 Code server|Could not reach the T3 Code server/i.test(err)) {
      throw new Error(`T3 Code server is not reachable: start it first (\`t3 serve\`). ${err.trim()}`);
    }
    throw e;
  }
}

// 추정: provider 인스턴스 id. 다르면 MSHR_T3_PROVIDER로 덮어쓴다.
const PROVIDER_IDS: Record<string, string> = { claude: "claude", codex: "codex" };

/** 에이전트 명령줄에서 provider와 --model을 읽는다. */
export function parseAgentCommand(command: string): { provider?: string; model?: string } {
  const kind = command.match(/(?:^|[\s/;&|])(claude|codex)(?=\s|$)/)?.[1];
  const model = command.match(/(?:--model|-m)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/);
  return { provider: kind ? PROVIDER_IDS[kind] : undefined, model: model?.[1] ?? model?.[2] ?? model?.[3] };
}

function modelArgs(command: string): string[] {
  const parsed = parseAgentCommand(command);
  const provider = process.env.MSHR_T3_PROVIDER ?? parsed.provider;
  const model = process.env.MSHR_T3_MODEL ?? parsed.model;
  // --provider와 --model은 같이 써야 한다. 하나만 알면 둘 다 생략한다.
  return provider && model ? ["--provider", provider, "--model", model] : [];
}

function bootMessage(env: Record<string, string>): string {
  const file = env.MSHR_BOOT_FILE;
  if (!file) throw new Error("t3code adapter needs env.MSHR_BOOT_FILE: the first message comes from that file");
  const text = readFileSync(file, "utf8");
  if (text.trim().length === 0) throw new Error(`boot file ${file} is empty`);
  return text;
}

const adapter: TerminalAdapter = {
  name: "t3code",
  spawn({ name, cwd, command, env }) {
    const message = bootMessage(env);
    let project = process.env.MSHR_T3_PROJECT;
    if (!project) {
      try {
        t3(["project", "add", cwd]);
      } catch (e) {
        // 이미 등록된 폴더면 오류다. 서버 문제는 아래 thread start가 다시 드러낸다.
        if (/not reachable/.test((e as Error).message)) throw e;
      }
      project = cwd;
    }
    const out = t3(["thread", "start", project, message, "--title", name, ...modelArgs(command), "--json"]);
    const id = findField(parseJson(out), ["threadId"]);
    if (!id) throw new Error(`t3 thread start did not print a threadId for ${name}: ${out.trim()}`);
    return id;
  },
  send(target, text) {
    // --wait 없이: 큐에 넣고 바로 돌아온다.
    t3(["thread", "send", target, text, "--json"]);
  },
  read(target, lines = 200) {
    const messages = Math.min(Math.max(lines, 10), 200);
    const out = t3(["thread", "show", target, "--messages", String(messages)]);
    return out.split("\n").slice(-lines).join("\n");
  },
  alive(target) {
    try {
      const out = t3(["thread", "show", target, "--messages", "0", "--json"]);
      const status = findField(parseJson(out), ["status"]);
      return !/^(archived|closed|deleted)$/i.test(status ?? "");
    } catch {
      return false;
    }
  },
  close() {
    // t3 thread에는 stop/archive가 없다 (start, send, show, list뿐). 의도된 no-op.
  },
  attachHint() {
    return "open the thread in T3 Code (web app on http://localhost:3773 or the desktop app); `t3 thread list` shows ids";
  },
};

export default adapter;
