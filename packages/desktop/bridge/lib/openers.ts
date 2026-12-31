/** 고친 폴더를 여는, 이 컴퓨터에 깔린 앱들. */
import { execFile, spawn } from "node:child_process";
import { existsSync, lstatSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, extname, join } from "node:path";
import { kindOf } from "./kinds.js";
import { say } from "./words.js";

export interface Opener { id: string; label: string; kind: "editor" | "terminal" | "folder" }
/** command: Linux에서 부르는 이름. macOS에서는 label과 같은 이름의 앱을 찾는다. app: 앱의 이름이 다르면. */
interface Known extends Opener { command?: string; app?: string }

const EDITORS: Known[] = [
  { id: "vscode", label: "VS Code", app: "Visual Studio Code", command: "code" },
  { id: "cursor", label: "Cursor", command: "cursor" },
  { id: "windsurf", label: "Windsurf", command: "windsurf" },
  { id: "zed", label: "Zed", command: "zed" },
  { id: "sublime", label: "Sublime Text", command: "subl" },
  { id: "intellij", label: "IntelliJ IDEA", command: "idea" },
  { id: "intellij-ce", label: "IntelliJ IDEA CE", command: "idea-community" },
  { id: "webstorm", label: "WebStorm", command: "webstorm" },
  { id: "pycharm", label: "PyCharm", command: "pycharm" },
  { id: "goland", label: "GoLand", command: "goland" },
  { id: "rustrover", label: "RustRover", command: "rustrover" },
  { id: "xcode", label: "Xcode" },
].map((one) => ({ ...one, kind: "editor" }));
const TERMINALS: Known[] = [{ id: "ghostty", label: "Ghostty" }, { id: "iterm", label: "iTerm" }, { id: "warp", label: "Warp" }, { id: "terminal", label: "Terminal" }].map((one) => ({ ...one, kind: "terminal" }));

const mac = process.platform === "darwin";
const APPS = ["/Applications", join(homedir(), "Applications"), "/System/Applications/Utilities"];
const nameOf = ({ app, label }: Known) => app ?? label;
const placeOf = (one: Known, env: NodeJS.ProcessEnv): string | undefined => mac
  ? APPS.map((dir) => join(dir, `${nameOf(one)}.app`)).find((path) => existsSync(path))
  : one.command && (env.PATH ?? "").split(delimiter).filter(Boolean).map((dir) => join(dir, one.command!)).find((path) => existsSync(path));

export function openersIn(env: NodeJS.ProcessEnv): Opener[] {
  const found = [...EDITORS, ...(mac ? TERMINALS : [])].filter((one) => placeOf(one, env));
  return [...found.map(({ id, label, kind }) => ({ id, label: id === "terminal" ? say("Terminal") : label, kind })), { id: "folder", label: mac ? "Finder" : say("File manager"), kind: "folder" }];
}

/** 띄우고 놓아둔다. */
const started = (command: string, args: string[], env: NodeJS.ProcessEnv) => new Promise<void>((done, fail) => {
  const child = spawn(command, args, { detached: true, stdio: "ignore", env });
  child.once("error", fail);
  child.once("spawn", () => { child.unref(); done(); });
});
const opened = (args: string[]) => new Promise<void>((done, fail) => execFile("/usr/bin/open", args, (error, _, err) => (error ? fail(new Error(err.trim() || error.message)) : done())));

/** 문서나 그림을 늘 여는 앱에서 연다. 에이전트가 다른 것을 가리키게 만든 링크는 열지 않는다. 여는 것이 곧 실행인 파일(.command 같은 것)은 결과의 종류(kinds.ts)에 없어 여기에 오지 않는다. */
export async function openFile(path: string, env: NodeJS.ProcessEnv): Promise<void> {
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (!file?.isFile()) throw new Error(say("This file is no longer there."));
  await (mac ? opened([path]) : started("xdg-open", [path], env));
}

/** 폴더는 그 자리를, 파일은 늘 여는 앱에서 연다. 스크립트와 macOS의 .app 같은 폴더는 여는 것이 곧 실행일 수 있어, 들어 있는 폴더를 연다. */
export function openPlace(path: string, env: NodeJS.ProcessEnv): Promise<void> {
  if (statSync(path, { throwIfNoEntry: false })?.isDirectory()) return openIn("folder", [extname(path) ? dirname(path) : path], env);
  return kindOf(path, true) === "code" ? openIn("folder", [dirname(path)], env) : openFile(path, env);
}

export function openIn(id: string, folders: string[], env: NodeJS.ProcessEnv): Promise<void> {
  const one = [...EDITORS, ...TERMINALS].find((known) => known.id === id);
  if (mac) return opened([...(one ? ["-a", nameOf(one)] : []), ...folders]);
  if (!one) return Promise.all(folders.map((folder) => started("xdg-open", [folder], env))).then(() => {});
  const place = placeOf(one, env);
  return place ? started(place, folders, env) : Promise.reject(new Error(say("{app} is no longer installed.", { app: one.label })));
}
