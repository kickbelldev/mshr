/** 이 컴퓨터에서 프로그램을 띄울 때의 환경. */
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";

export type Env = NodeJS.ProcessEnv;

/** 화면에 적는 경로에서 홈 폴더를 줄인다. */
export const tilde = (text: string) => text.replaceAll(homedir(), "~");

/** 사용자의 로그인 셸이 갖는 환경. Finder에서 연 앱은 셸 설정의 PATH와 키를 받지 못한다. */
export function loginEnv(): Promise<NodeJS.ProcessEnv> {
  const mark = `mshr${randomUUID()}`;
  return new Promise((done) => {
    const child = execFile(process.env.SHELL || "/bin/sh", ["-lic", `'${process.execPath}' -p '"${mark}"+JSON.stringify(process.env)'`], { timeout: 8000, maxBuffer: 4 << 20 }, (_, out) => {
      try {
        // 셸 설정이 다른 글을 찍을 수 있어 표시 뒤만 읽는다.
        done(JSON.parse(String(out).split(mark)[1]!.split("\n")[0]!) as NodeJS.ProcessEnv);
      } catch {
        done(process.env);
      }
    });
    child.stdin?.end();
  });
}
