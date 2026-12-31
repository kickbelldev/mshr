/**
 * 창이 없을 때 컴퓨터의 알림을 띄운다. 앱의 이름으로 띄워야 눌렀을 때 앱이 열리므로, 앱의 실행 파일을 --notify로 부르고 표준 입력으로 내용을 준다(src/notify.rs).
 * 그 프로그램은 백본과 따로 돌아, 백본이 바로 끝나도 알림은 뜬다.
 */
import { spawn } from "node:child_process";

/** app: 앱의 실행 파일. 없으면 아무것도 하지 않는다. */
export function notifier(app: string | undefined, fail: (error: unknown) => void): (news: object) => void {
  if (!app) return () => {};
  return (news) => {
    const child = spawn(app, ["--notify"], { detached: true, stdio: ["pipe", "ignore", "inherit"] });
    child.once("error", fail);
    child.stdin!.on("error", () => {});
    child.stdin!.end(JSON.stringify(news));
    child.unref();
  };
}
