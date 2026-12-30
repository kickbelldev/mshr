/**
 * 컴퓨터를 다시 켠 뒤 로그인하면 앱의 창 없이 백본만 뜨게 한다. macOS의 launchd가 ~/Library/LaunchAgents의 파일을 읽어 앱을 --backbone으로 부른다.
 * 파일만 두고 launchctl은 부르지 않는다. 지금은 백본이 이미 돌고 있고, launchd는 다음 로그인 때 읽는다.
 */
import { replaceFile } from "@mshr/core";
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const LABEL = "dev.mshr.desktop.backbone";

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const string = (text: string) => `<string>${escaped(text)}</string>`;

/** app: 앱의 실행 파일. log: 앱이 백본을 띄우지 못했을 때 까닭을 적을 곳. */
const agentOf = (app: string, log: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(LABEL)}
  <key>AssociatedBundleIdentifiers</key>${string("dev.mshr.desktop")}
  <key>ProgramArguments</key><array>${string(app)}${string("--backbone")}</array>
  <key>RunAtLoad</key><true/>
  <!-- 앱은 백본을 띄우고 바로 끝난다. 백본과 그것이 띄운 에이전트는 남고, 창에서 띄웠을 때처럼 느려지지 않는다. -->
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key>${string("Interactive")}
  <key>StandardErrorPath</key>${string(log)}
</dict></plist>
`;

/**
 * 돌려주는 함수에 다음 로그인 때 떠야 하는지를 알려 준다. 바뀔 때만 파일을 쓰거나 지운다.
 * 로그인할 때 뜬 것은 셸의 환경 변수를 받지 못해 늘 기본 상태 폴더를 본다. 다른 폴더를 쓰는 백본은 그 파일을 건드리지 않는다.
 */
export function atLogin(app: string | undefined, log: string, { platform, env, home }: { platform: string; env: NodeJS.ProcessEnv; home: string } = { platform: process.platform, env: process.env, home: homedir() }): (wanted: boolean) => void {
  if (!app || platform !== "darwin" || env.MSHR_STATE_DIR || env.XDG_STATE_HOME) return () => {};
  const file = join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
  let now: boolean | undefined;
  return (wanted) => {
    if (wanted === now) return;
    // 쓰지 못하는 폴더면 매번 다시 해 보지 않는다.
    now = wanted;
    if (!wanted) return rmSync(file, { force: true });
    mkdirSync(dirname(file), { recursive: true });
    replaceFile(file, agentOf(app, log));
  };
}
