/** 이 컴퓨터에서 프로그램을 띄울 때의 환경. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { CLIENT_ENV } from "../../../cli/src/connectors.js";

export type Env = NodeJS.ProcessEnv;

/**
 * 앱을 연 자리가 남긴 것. 다른 에이전트나 msh의 멤버, msh가 띄운 에이전트의 셸에서도 앱을 열 수 있다.
 * 에이전트를 알아보는 표시는 커넥터가 밝힌 것을 그대로 쓴다: 새 커넥터가 생기면 여기서도 지워진다.
 */
const OPENED_FROM = [...CLIENT_ENV, "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION", "MSHR_ROOT", "MSHR_GRAPH", "MSHR_MEMBER", "MSHR_SESSION", "MSHR_NODE", "MSHR_PROMPT_FILE", "MSHR_WORK", "MSHR_CLAUDE_HOOKS", "MSHR_CODEX_HOOKS"];

/** env에서 앱을 연 자리의 흔적을 지운다. 남으면 앱이 띄운 에이전트의 msh가 자기를 다른 에이전트나 멤버로 안다. */
export function forgetOpener(env: Env): Env {
  for (const name of OPENED_FROM) delete env[name];
  return env;
}

/** 화면에 적는 경로에서 홈 폴더를 줄인다. */
export const tilde = (text: string) => text.replaceAll(homedir(), "~");

/**
 * 사용자의 로그인 셸이 갖는 환경에서, 앱을 연 자리의 흔적을 뺀 것. 에이전트와 준비 명령, 편집기를 모두 이것으로 띄운다. Finder에서 연 앱은 셸 설정의 PATH와 키를 받지 못한다.
 * 백본은 며칠씩 돌 수 있어, 그새 사용자가 바꾼 것을 다시 읽을 수 있어야 한다(refresh). 이미 받아 간 쪽도 새것을 보게 같은 객체를 고쳐 쓴다.
 */
export class Login {
  /** 아직 읽지 못했으면 이 프로그램의 것이다. */
  readonly now: Env = forgetOpener({ ...process.env });
  /** 처음 읽은 뒤에 풀린다. */
  readonly ready: Promise<Env>;
  private at = 0;

  constructor(private ask = askShell) {
    this.ready = this.read();
  }

  /** 읽은 지 오래됐으면 다시 읽는다. */
  refresh(): void {
    if (Date.now() - this.at > FRESH_FOR) void this.read();
  }

  private async read(): Promise<Env> {
    this.at = Date.now();
    const found = await this.ask();
    if (found) {
      forgetOpener(found);
      for (const name of Object.keys(this.now)) if (!(name in found)) delete this.now[name];
      Object.assign(this.now, found);
      // 저장소가 쓰는 필터(git-lfs 등)를 core가 부르는 Git도 찾게 한다.
      if (found.PATH) process.env.PATH = found.PATH;
    }
    return this.now;
  }
}
const FRESH_FOR = 60_000;

/** 셸에 묻는다. 답하지 못하면 undefined. */
function askShell(): Promise<Env | undefined> {
  const mark = `mshr${randomUUID()}`;
  return new Promise((done) => {
    const child = execFile(process.env.SHELL || "/bin/sh", ["-lic", `'${process.execPath}' -p '"${mark}"+JSON.stringify(process.env)'`], { timeout: 8000, maxBuffer: 4 << 20 }, (_, out) => {
      try {
        // 셸 설정이 다른 글을 찍을 수 있어 표시 뒤만 읽는다.
        done(JSON.parse(String(out).split(mark)[1]!.split("\n")[0]!) as Env);
      } catch {
        done(undefined);
      }
    });
    child.stdin?.end();
  });
}
