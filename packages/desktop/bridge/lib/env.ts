/** 이 컴퓨터에서 프로그램을 띄울 때의 환경. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";

export type Env = NodeJS.ProcessEnv;

/** 화면에 적는 경로에서 홈 폴더를 줄인다. */
export const tilde = (text: string) => text.replaceAll(homedir(), "~");

/**
 * 사용자의 로그인 셸이 갖는 환경. Finder에서 연 앱은 셸 설정의 PATH와 키를 받지 못한다.
 * 백본은 며칠씩 돌 수 있어, 그새 사용자가 바꾼 것을 다시 읽을 수 있어야 한다(refresh). 이미 받아 간 쪽도 새것을 보게 같은 객체를 고쳐 쓴다.
 */
export class Login {
  /** 아직 읽지 못했으면 이 프로그램의 것이다. */
  readonly now: Env = { ...process.env };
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
