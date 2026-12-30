import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { replaceFile } from "./atomic-file.js";
import { pidAlive } from "./dir-lock.js";
import { deriveState } from "./state.js";
import { isCurrentRun } from "./node-state.js";
import type { Store } from "./store.js";
import { matchProcess, readableStart, type ProcessMark } from "./worker-owner.js";

/**
 * msh가 띄운 노드 프로세스 하나 (processes/<id>.json). 노드 명령은 자체 프로세스 그룹에서 돌아 워커가 죽어도 남으므로,
 * 워커가 아닌 쪽(다음 워커, msh stop)도 찾아서 끝낼 수 있게 띄운 직후에 적고 끝나면 지운다.
 */
export interface RunProcess extends ProcessMark {
  id: string;
  node: string;
  key: string;
  /** 그룹 대표의 PID (= 프로세스 그룹 id). */
  pid: number;
  host: string;
  at: string;
}

const TERM_GRACE_MS = 500;
const KILL_GRACE_MS = 1000;
const POLL_MS = 25;
const POSIX = process.platform !== "win32";

const folder = (store: Store) => join(store.dir, "processes");
const file = (store: Store, id: string) => join(folder(store), `${id}.json`);

/**
 * 방금 띄운 프로세스를 적고, 기록을 지우는 함수를 돌려준다.
 * Windows에는 프로세스 그룹이 없고 시작 시각 조회가 느려 적지 않는다 (워커가 살아 있는 동안의 종료만 지원한다).
 */
export function recordProcess(store: Store, node: string, key: string, pid: number): () => void {
  if (!POSIX) return () => {};
  let started: string | undefined;
  try {
    started = readableStart(pid);
  } catch {
    // 적기 전에 이미 끝났다.
    return () => {};
  }
  const record: RunProcess = { id: randomUUID(), node, key, pid, host: hostname(), ...(started === undefined ? {} : { started }), at: new Date().toISOString() };
  mkdirSync(folder(store), { recursive: true });
  replaceFile(file(store, record.id), JSON.stringify(record));
  return () => rmSync(file(store, record.id), { force: true });
}

function readProcesses(store: Store): RunProcess[] {
  let names: string[];
  try {
    names = readdirSync(folder(store));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
  return names.filter((n) => n.endsWith(".json")).flatMap((n) => {
    try {
      return [JSON.parse(readFileSync(join(folder(store), n), "utf8")) as RunProcess];
    } catch {
      return []; // 읽는 사이 끝나서 지워졌다
    }
  });
}

/** 그룹에 살아 있는 프로세스가 있는가. 거둬지지 않은 좀비만 남은 그룹은 끝난 것이다. */
function groupAlive(pgid: number): boolean {
  if (!pidAlive(POSIX ? -pgid : pgid)) return false;
  if (process.platform !== "linux") return true;
  return readdirSync("/proc").some((name) => {
    if (!/^\d+$/.test(name)) return false;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "utf8");
      const [state, , group] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      return Number(group) === pgid && state !== "Z" && state !== "X";
    } catch {
      return false; // 훑는 사이 끝났다
    }
  });
}

function signalGroup(pgid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(POSIX ? -pgid : pgid, signal);
  } catch {
    // 이미 끝났거나 권한이 없다. 결과는 groupAlive로 확인한다.
  }
}

async function groupGone(pgid: number, withinMs: number): Promise<boolean> {
  for (const until = Date.now() + withinMs; ; ) {
    if (!groupAlive(pgid)) return true;
    if (Date.now() >= until) return false;
    await sleep(POLL_MS);
  }
}

/** 프로세스 그룹을 끝낸다: SIGTERM, 500ms 뒤에도 남아 있으면 SIGKILL. 모두 끝났으면 true. */
export async function endGroup(pgid: number): Promise<boolean> {
  signalGroup(pgid, "SIGTERM");
  if (await groupGone(pgid, TERM_GRACE_MS)) return true;
  signalGroup(pgid, "SIGKILL");
  return groupGone(pgid, KILL_GRACE_MS);
}

/** 마지막 부팅 시각. macOS sandbox는 이 조회도 막는다. */
function bootedAt(): number | undefined {
  try {
    return Date.now() - uptime() * 1000;
  } catch {
    return undefined;
  }
}

/** 기록한 그 프로세스(그룹)가 아직 있는가. unknown: 다른 호스트의 것이거나 sandbox 안이라 알 수 없다. */
function probe(p: RunProcess): "live" | "gone" | "unknown" {
  const here = p.host === hostname();
  if (pidAlive(p.pid)) {
    // 시작 시각이 없는 기록은 이 호스트의 것일 때만 대조할 수 있다.
    if (p.started === undefined && !here) return "unknown";
    try {
      const match = matchProcess(p.pid, p);
      if (match === "same") return "live";
      if (match === "unknown") return "unknown";
    } catch {
      if (pidAlive(p.pid)) return "unknown";
    }
    return here ? "gone" : "unknown";
  }
  if (!here) return "unknown";
  // 대표는 끝나고 자식만 남은 그룹. 그룹이 있는 동안 그 PID는 재사용되지 않지만, 재부팅 전의 기록은 믿을 수 없다.
  if (!groupAlive(p.pid)) return "gone";
  const booted = bootedAt();
  if (booted === undefined) return "unknown";
  return Date.parse(p.at) >= booted - 2000 ? "live" : "gone";
}

/**
 * 지금 그래프 상태의 실행이 아닌 프로세스를 모두 끝낸다: 죽은 워커가 남긴 것, 멈추거나 지운 노드의 것.
 * 끝내지 못한 것을 돌려준다. 이 호스트에 살아 있지만 확인할 수 없는 것도 신호를 보내지 않고 돌려준다.
 */
export async function endStrayProcesses(store: Store): Promise<RunProcess[]> {
  // 목록을 먼저 읽는다: start를 기록한 뒤에 띄우므로, 나중에 읽은 상태에는 목록에 있는 실행의 start가 반드시 있다.
  const processes = readProcesses(store);
  if (processes.length === 0) return [];
  const state = deriveState(store.events());
  const left = await Promise.all(processes.map(async (p) => {
    if (isCurrentRun(state, p.node, p.key)) return [];
    const found = probe(p);
    if (found === "unknown") return p.host === hostname() ? [p] : [];
    if (found === "live" && !(await endGroup(p.pid))) return [p];
    rmSync(file(store, p.id), { force: true });
    return [];
  }));
  return left.flat();
}
