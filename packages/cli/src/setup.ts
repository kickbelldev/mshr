import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { mshCommand, type AppCli, type PluginSetup } from "@mshr/core";
import { CONNECTORS, connectorFor } from "./connectors.js";
import { UsageError } from "./input.js";

type Out = (text: string, data: unknown) => void;

/** 저장소를 받는 명령도 있어 넉넉하게 둔다. 응답이 없으면 끊고 그 앱만 실패로 알린다. */
const COMMAND_TIMEOUT_MS = 180_000;

interface SetupResult {
  client: string;
  app: string;
  state: "installed" | "updated" | "current" | "off" | "not-found" | "failed" | "dry-run";
  version?: string;
  /** GitHub 저장소가 아닌 출처. */
  from?: string;
  /** dry-run이 부르려던 명령. */
  commands?: string[];
  reason?: string;
}

/** 앱의 명령을 찾는 곳. 테스트는 이 컴퓨터에 깔린 앱을 건드리지 않게 다른 곳을 준다. */
export interface Host {
  path: string;
  home: string;
  /** 앱에 딸려 온 명령의 절대 경로를 찾을 뿌리. */
  root: string;
}
const thisComputer = (): Host => ({ path: process.env.PATH ?? "", home: homedir(), root: "/" });

const setups = (): [string, PluginSetup][] => Object.values(CONNECTORS).flatMap((c) => (c.pluginSetup ? [[c.name, c.pluginSetup]] : []));

function runnable(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** 앱의 명령. PATH가 먼저고, 없으면 앱에 딸려 온 자리를 본다. */
function findCommand(setup: PluginSetup, host: Host): string | undefined {
  const onPath = host.path.split(delimiter).filter(Boolean).map((dir) => join(dir, setup.command));
  const places = (setup.places ?? []).map((p) => (p.startsWith("~/") ? join(host.home, p.slice(2)) : join(host.root, p)));
  return [...onPath, ...places].find(runnable);
}

function call(file: string, shown: string, args: readonly string[]): string {
  const r = spawnSync(file, args, {
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
    // 저장소를 받을 때 로그인 창에서 멈추지 않게 한다.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  if (r.error || r.status !== 0) {
    const timedOut = (r.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT";
    const why = timedOut ? `no answer in ${COMMAND_TIMEOUT_MS / 1000}s` : r.error?.message ?? (r.stderr.trim() || r.stdout.trim() || `exit ${r.status}`);
    throw new Error(`${shown} ${args.join(" ")}: ${why}`);
  }
  return r.stdout;
}

function setUp(client: string, setup: PluginSetup, dryRun: boolean, progress: (line: string) => void, host: Host): SetupResult {
  const base = { client, app: setup.app };
  const file = findCommand(setup, host);
  if (!file) return { ...base, state: "not-found" };
  const commands: string[] = [];
  const cli: AppCli = {
    read(args) {
      const text = call(file, setup.command, args);
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`${setup.command} ${args.join(" ")} did not print JSON; update ${setup.app} and try again`);
      }
    },
    run(args) {
      const line = [setup.command, ...args].join(" ");
      commands.push(line);
      if (dryRun) return;
      progress(`$ ${line}`);
      call(file, setup.command, args);
    },
  };
  try {
    const before = setup.installed(cli);
    // 사용자가 꺼 둔 것은 선택이다. 설치 명령은 다시 켜 버리므로 부르지 않는다.
    if (before && !before.enabled) return { ...base, ...before, state: "off" };
    setup.install(cli, before);
    if (dryRun) return { ...base, state: "dry-run", commands };
    const after = setup.installed(cli);
    if (!after) throw new Error(`${setup.app} accepted the commands but does not list the plugin`);
    const { version, from } = after;
    const state = !before ? "installed" : before.version === version ? "current" : "updated";
    return { ...base, state, ...(version ? { version } : {}), ...(from ? { from } : {}) };
  } catch (e) {
    return { ...base, state: "failed", reason: (e as Error).message };
  }
}

function render(r: SetupResult, setup: PluginSetup): string {
  const detail = `${r.version ? ` ${r.version}` : ""}${r.from ? ` (from ${r.from})` : ""}`;
  switch (r.state) {
    case "installed": return `${r.app}: installed mshr${detail}`;
    case "updated": return `${r.app}: updated mshr to${detail}`;
    case "current": return `${r.app}: mshr${detail} is already up to date`;
    case "off": return `${r.app}: mshr${detail} is installed but turned off, so it was left alone. To turn it on: ${setup.enableHint}`;
    case "not-found": return `${r.app}: skipped, no ${setup.command} command found`;
    case "failed": return `${r.app}: failed\n  ${r.reason!.replaceAll("\n", "\n  ")}`;
    case "dry-run": return [`${r.app}: would run`, ...r.commands!.map((c) => `  ${c}`)].join("\n");
  }
}

/**
 * msh setup [client...]: 이 컴퓨터에 깔린 앱을 찾아 mshr 플러그인을 설치하거나 최신으로 맞춘다. 앱마다 따로 해서 하나가 실패해도 나머지는 한다.
 * msh connect와 다르다: connect는 프로젝트마다 서브에이전트 정의를 쓰고, setup은 컴퓨터에 한 번 플러그인을 설치하며 프로젝트를 건드리지 않는다.
 */
export function setup(names: readonly string[], opts: { dryRun: boolean; progress?: (line: string) => void }, out: Out, host: Host = thisComputer()): number {
  const all = setups();
  const known = all.map(([name]) => name).join(", ");
  for (const name of names) {
    let connector;
    try {
      connector = connectorFor(name);
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    if (!connector.pluginSetup) throw new UsageError(`${name} has no plugin to install (${mshCommand(`connect ${name}`)} shows how to use it). Plugins: ${known}`);
  }
  const targets = names.length ? all.filter(([name]) => names.includes(name)) : all;
  const progress = opts.progress ?? (() => {});
  const done = targets.map(([name, s]) => ({ setup: s, result: setUp(name, s, opts.dryRun, progress, host) }));
  const results = done.map((d) => d.result);
  const found = results.some((r) => r.state !== "not-found");
  const lines = done.map((d) => render(d.result, d.setup));
  if (!found) lines.push("", `No supported app was found on this computer. For another agent, add the instructions to its rules file: ${mshCommand("skill")} >> AGENTS.md`);
  else if (results.some((r) => r.state === "installed" || r.state === "updated")) lines.push("", "Restart the app or open a new conversation to load the plugin.");
  out(lines.join("\n"), { results });
  // 이름을 댄 앱이 없으면 실패다. 이름 없이 부르면 깔린 앱만 대상이다.
  const failed = results.some((r) => r.state === "failed" || (names.length > 0 && r.state === "not-found"));
  return failed || !found ? 1 : 0;
}
