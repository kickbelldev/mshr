/**
 * 컴퓨터를 다시 켠 뒤 로그인하면 앱의 창 없이 백본만 뜨게 한다. macOS의 launchd가 ~/Library/LaunchAgents의 파일을 읽어 앱을 --backbone으로 부른다.
 * 파일만 두고 launchctl은 부르지 않는다. 지금은 백본이 이미 돌고 있고, launchd는 다음 로그인 때 읽는다.
 */
import { replaceFile } from "@mshr/core";
import { isUsualStateHome } from "@mshr/project";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const LABEL = "dev.mshr.desktop.backbone";

const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const string = (text: string) => `<string>${escaped(text)}</string>`;

/** app: 앱의 실행 파일. state: 환경 변수로 정한 상태 폴더. launchd는 셸의 환경 변수를 주지 않으므로 적어 둔다. log: 앱이 백본을 띄우지 못했을 때 까닭을 적을 곳. */
const agentOf = (label: string, app: string, state: string | undefined, log: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${string(label)}
  <key>AssociatedBundleIdentifiers</key>${string("dev.mshr.desktop")}
  <key>ProgramArguments</key><array>${string(app)}${string("--backbone")}</array>${state === undefined ? "" : `
  <key>EnvironmentVariables</key><dict><key>MSHR_STATE_DIR</key>${string(state)}</dict>`}
  <key>RunAtLoad</key><true/>
  <!-- 앱은 백본을 띄우고 바로 끝난다. 백본과 그것이 띄운 에이전트는 남고, 창에서 띄웠을 때처럼 느려지지 않는다. -->
  <key>AbandonProcessGroup</key><true/>
  <key>ProcessType</key>${string("Interactive")}
  <key>StandardErrorPath</key>${string(log)}
</dict></plist>
`;

/**
 * 돌려주는 함수에 다음 로그인 때 떠야 하는지를 알려 준다. 바뀔 때만 파일을 쓰거나 지운다.
 * 백본이 상태 폴더마다 하나이므로 파일도 그렇다. 시험 삼아 다른 폴더로 띄운 앱이 진짜 앱의 것을 바꾸지 않는다.
 * 그 폴더가 없어졌으면, 다음 로그인 때 뜬 백본이 기다릴 예약이 없는 것을 보고 파일을 지운다.
 */
export function atLogin(app: string | undefined, state: string, { platform, home }: { platform: string; home: string } = { platform: process.platform, home: homedir() }): (wanted: boolean) => void {
  if (!app || platform !== "darwin") return () => {};
  const dir = resolve(state);
  const usual = isUsualStateHome(dir, home);
  const label = usual ? LABEL : `${LABEL}.${createHash("sha256").update(dir).digest("hex").slice(0, 8)}`;
  const file = join(home, "Library", "LaunchAgents", `${label}.plist`);
  let now: boolean | undefined;
  return (wanted) => {
    if (wanted === now) return;
    // 쓰지 못하는 폴더면 매번 다시 해 보지 않는다.
    now = wanted;
    if (!wanted) return rmSync(file, { force: true });
    mkdirSync(dirname(file), { recursive: true });
    replaceFile(file, agentOf(label, app, usual ? undefined : dir, join(dir, "desktop", "backbone.log")));
  };
}
