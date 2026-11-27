import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { findField, parseJson, shellQuote, type SessionStatus, type TerminalAdapter } from "@mshr/core";

// T3 Code (https://github.com/pingdotgg/t3code): 터미널이 아니라 로컬 서버(데스크톱 앱 또는 `t3 serve`, 기본 포트 3773)가
// 스레드 안에서 에이전트(Claude, Codex ...)를 돌린다. 멤버 하나 = 스레드 하나. t3 v0.1.13 실측 CLI:
// - t3 project add <path> --title <name> : cwd를 프로젝트로 등록. thread start의 <project>는 프로젝트 id 또는 "프로젝트 안의 경로"여야 하고,
//     어느 프로젝트에도 속하지 않으면 "No T3 Code project matches <path>"로 실패한다. 그래서 spawn이 먼저 add 한다.
//     이미 프로젝트면 오류가 나므로 무시한다. 이 프로세스가 추가한 폴더는 addedProjects에 기록한다.
// - t3 thread start --title <t> [--provider <id> --model <slug>] --json <project> - : 메시지는 `-`로 stdin에서 읽는다
//     (부트 프롬프트가 길고 여러 줄이다). --wait는 쓰지 않는다 (spawn은 빨리 돌아와야 한다).
//     start/show의 JSON 모양은 실측 전이라 방어적으로 파싱한다 (id는 threadId/id, 텍스트는 messages의 text/content).
// - t3 thread send --json <thread> - : 바쁜 스레드는 다음 턴으로 큐잉한다. --wait 없이 stdin으로 보낸다.
// - t3 thread show [--messages n] [--json] <thread> : 상태와 최근 메시지. read는 텍스트 출력, alive는 --json 출력을 쓴다.
// - t3 thread list [--project p] [--json] : 어댑터는 쓰지 않는다.
// - thread stop/archive/interrupt는 없다. `t3 project remove [--force] <project>`는 프로젝트(와 --force면 모든 스레드)를 지우므로
//   사용자 데이터라 어댑터는 절대 부르지 않는다.
// 환경 변수: MSHR_T3_BIN (바이너리 경로, 기본 t3), MSHR_T3_PROVIDER (provider 인스턴스 id 강제), MSHR_T3_MODEL (모델 slug 강제),
// MSHR_T3_BASE_DIR (--base-dir).
//
// 멤버 env: 스레드의 에이전트는 t3 서버가 띄우는 프로세스라서 spawn의 env(MSHR_MEMBER, MSHR_GROUP, PATH의 msh 등)를 전달할 길이 없다.
// 첫 메시지로 쓰이는 env.MSHR_BOOT_FILE의 "내용"만 전달된다 (경로가 아님). 에이전트 안에서 $MSHR_MEMBER를 읽는 지침은 동작하지 않으므로
// 필요한 값은 부트 파일 본문에 들어 있어야 한다. 서버 프로세스의 PATH에 msh가 없으면 에이전트가 msh를 못 부를 수도 있다.
//
// 터미널 모양 인터페이스와 맞지 않는 곳:
// 1. command는 실행되지 않는다. 에이전트 종류(claude/codex)와 --model만 읽고 나머지 인자·셸 치환은 버린다.
//    새 프로젝트는 기본 모델이 없어서 --provider/--model을 항상 넘긴다 (claude -> claudeAgent/claude-opus-5-5, codex -> codex/gpt-6-astra,
//    명령줄 --model과 MSHR_T3_PROVIDER/MSHR_T3_MODEL이 우선). claude/codex가 아니고 MSHR_T3_PROVIDER도 없으면 spawn이 실패한다.
// 2. 서버가 떠 있어야 한다. 없으면 오류.
// 3. cwd가 프로젝트로 등록된다 (git worktree도 각자 별도 프로젝트). 프로젝트가 쌓이고 어댑터는 지우지 않는다.
// 4. send는 항상 큐잉이라 진행 중인 턴을 끊지 않는다. Esc/Ctrl-C 같은 키 입력은 없다.
// 5. read는 화면이 아니라 상태 줄과 최근 메시지 텍스트다. 메시지 수(최대 200)로 가져온 뒤 마지막 lines줄을 자른다.
// 6. alive는 "show가 성공하고 상태가 error/closed/archived/deleted가 아님"이다. status()는 스레드 상태 단어를 working/idle/waiting/exited로 옮긴다
//    (모르는 단어는 undefined라 msh가 read로 짐작한다). 실제 단어 목록은 아직 실측 전이라 넓게 맞춘다.
// 7. close: CLI에 중지/보관이 없다 → 의도된 no-op. 스레드와 진행 중인 run은 T3 Code에서 직접 정리한다.
// 8. 승인 요청은 "Waiting for N answer(s)."로 보이고 send로 답할 수 없다. status()가 waiting으로 알려 msh org에 뜨고, 사람은 T3 Code 화면에서 응답한다.
// 9. attachHint: tmux attach 같은 것이 없고 T3 Code 앱에서 본다.

/** 이 프로세스가 project add로 추가한 폴더 (참고용: 어댑터는 프로젝트를 지우지 않는다). */
export const addedProjects = new Set<string>();
/** 마지막 thread start의 원본 출력 (JSON 모양 확인용, smoke가 출력한다). */
export let lastStartOutput = "";

const bin = () => process.env.MSHR_T3_BIN ?? "t3";
const baseDirArgs = (): string[] => (process.env.MSHR_T3_BASE_DIR ? ["--base-dir", process.env.MSHR_T3_BASE_DIR] : []);

/** t3 실행. 메시지는 stdin으로 넘길 수 있다 (runTool은 stdin이 없다). */
function t3(args: string[], input?: string): string {
  try {
    return execFileSync(bin(), [...args, ...baseDirArgs()], {
      encoding: "utf8",
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      input,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (e) {
    const err = `${(e as { stderr?: string }).stderr ?? ""}${(e as Error).message}`;
    if (/No running T3 Code server|Could not reach the T3 Code server|ECONNREFUSED/i.test(err)) {
      throw new Error(`T3 Code server is not reachable: start the app or \`t3 serve\` first. ${err.trim()}`);
    }
    throw e;
  }
}

// provider 인스턴스 id는 드라이버 종류와 같다 (t3 contracts providerInstance.ts): Claude = "claudeAgent", Codex = "codex".
// 기본 모델은 contracts model.ts의 DEFAULT_MODEL_BY_PROVIDER. 새로 등록한 프로젝트는 기본 모델이 없어서
// thread start가 "Pass modelSelection"으로 실패하므로 --provider/--model을 항상 넘긴다.
const PROVIDER_IDS: Record<string, string> = { claude: "claudeAgent", codex: "codex" };
const DEFAULT_MODELS: Record<string, string> = { claudeAgent: "claude-opus-5-5", codex: "gpt-6-astra" };

/** 에이전트 명령줄에서 provider와 --model을 읽는다. */
export function parseAgentCommand(command: string): { provider?: string; model?: string } {
  const kind = command.match(/(?:^|[\s/;&|])(claude|codex)(?=\s|$)/)?.[1];
  const model = command.match(/(?:--model|-m)(?:=|\s+)(?:"([^"]+)"|'([^']+)'|([^\s"']+))/);
  return { provider: kind ? PROVIDER_IDS[kind] : undefined, model: model?.[1] ?? model?.[2] ?? model?.[3] };
}

/** 우선순위: MSHR_T3_PROVIDER/MSHR_T3_MODEL > 명령줄 > 기본값. 알 수 없으면 던진다 (생략하면 t3가 실패한다). */
export function modelArgs(command: string): string[] {
  const parsed = parseAgentCommand(command);
  const provider = process.env.MSHR_T3_PROVIDER ?? parsed.provider;
  if (!provider) throw new Error(`cannot derive a T3 provider from command "${command}": use claude/codex or set MSHR_T3_PROVIDER`);
  const model = process.env.MSHR_T3_MODEL ?? parsed.model ?? DEFAULT_MODELS[provider];
  if (!model) throw new Error(`no default model for T3 provider "${provider}": set MSHR_T3_MODEL`);
  return ["--provider", provider, "--model", model];
}

/**
 * 첫 메시지. 스레드의 에이전트는 t3 서버가 띄워서 spawn env(MSHR_ROOT, PATH 앞의 msh shim 등)를 받지 못하므로,
 * msh를 부르는 정확한 방법을 부트 프롬프트 앞에 적는다.
 */
export function bootMessage(env: Record<string, string>): string {
  const file = env.MSHR_BOOT_FILE;
  if (!file) throw new Error("t3code adapter needs env.MSHR_BOOT_FILE: the first message comes from that file");
  const text = readFileSync(file, "utf8");
  if (text.trim().length === 0) throw new Error(`boot file ${file} is empty`);
  const vars = ["MSHR_ROOT", "MSHR_GRAPH", "MSHR_MEMBER"].filter((k) => env[k]).map((k) => `${k}=${shellQuote(env[k]!)}`);
  const shim = env.PATH?.split(":").find((d) => d.endsWith("/.mshr/bin"));
  if (vars.length === 0 && !shim) return text;
  const msh = shim ? shellQuote(`${shim}/msh`) : "msh";
  return (
    `Your shell does not have mshr's environment. Wherever these instructions say \`msh\`, run:\n` +
    `  env ${vars.join(" ")} ${msh}\n` +
    `(for example: env ${vars.join(" ")} ${msh} status)\n\n` +
    text
  );
}

/** T3 스레드 상태 단어를 msh 세션 상태로. 모르는 단어는 undefined (msh가 화면으로 짐작). */
export function threadStatus(status: string | undefined, text = ""): SessionStatus | undefined {
  const waiting = text.match(/Waiting for \d+ answers?\.?/i)?.[0];
  const s = (status ?? "").toLowerCase();
  if (/error|closed|archived|deleted/.test(s)) return { state: "exited" };
  if (waiting || /approv|await|waiting|input|question|blocked|pending/.test(s)) {
    return { state: "waiting", detail: `${waiting ?? status} (answer it in T3 Code)` };
  }
  if (/run|work|busy|stream|progress|start/.test(s)) return { state: "working" };
  if (/idle|ready|done|complete|finish|stop/.test(s)) return { state: "idle" };
  return undefined;
}

/** thread start 출력에서 스레드 id를 찾는다: JSON(threadId/id)이거나, JSON이 아니면 첫 토큰. */
export function parseThreadId(out: string): string | undefined {
  const json = parseJson(out);
  if (json !== undefined) return findField(json, ["threadId", "id"]);
  const text = out.trim();
  return /^\S+$/.test(text) ? text : text.match(/\b(?:thread[ :_-]*)?([0-9a-f]{8}-[0-9a-f-]{27})\b/i)?.[1];
}

const adapter: TerminalAdapter = {
  name: "t3code",
  spawn({ name, cwd, command, env }) {
    const message = bootMessage(env);
    const model = modelArgs(command);
    try {
      t3(["project", "add", cwd, "--title", name]);
      addedProjects.add(cwd);
    } catch (e) {
      // 이미 프로젝트인 폴더는 오류다. 서버 문제만 여기서 올리고, 나머지는 thread start가 드러낸다.
      if (/not reachable/.test((e as Error).message)) throw e;
    }
    const out = t3(["thread", "start", "--title", name, ...model, "--json", cwd, "-"], message);
    lastStartOutput = out;
    const id = parseThreadId(out);
    if (!id) throw new Error(`t3 thread start did not print a thread id for ${name}: ${out.trim()}`);
    return id;
  },
  send(target, text) {
    // --wait 없이: 큐에 넣고 바로 돌아온다.
    t3(["thread", "send", "--json", target, "-"], text);
  },
  read(target, lines = 200) {
    const messages = Math.min(Math.max(lines, 10), 200);
    const out = t3(["thread", "show", "--messages", String(messages), target]);
    return out.split("\n").slice(-lines).join("\n");
  },
  alive(target) {
    try {
      const out = t3(["thread", "show", "--messages", "0", "--json", target]);
      const status = findField(parseJson(out), ["status"]);
      return !/^(error|closed|archived|deleted)$/i.test(status ?? "");
    } catch {
      return false;
    }
  },
  status(target) {
    let out: string;
    try {
      out = t3(["thread", "show", "--messages", "0", "--json", target]);
    } catch {
      return { state: "exited" };
    }
    return threadStatus(findField(parseJson(out), ["status"]), out);
  },
  close() {
    // t3 thread에는 stop/archive가 없다 (list, start, send, show뿐). 프로젝트 삭제는 사용자 데이터라 하지 않는다. 의도된 no-op.
  },
  attachHint() {
    return "open the thread in T3 Code (desktop app or web app on http://localhost:3773); `t3 thread list --project <folder>` shows ids";
  },
};

export default adapter;
