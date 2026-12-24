import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { mshCommand } from "./commands.js";

const HELD = new Set<string>();

export interface LockOwner {
  pid: number;
  host: string;
  /** Linux: 소유자의 PID 네임스페이스. 샌드박스(Codex 등) 안과 밖은 호스트 이름이 같아도 서로의 PID를 볼 수 없다. */
  pidNs?: string;
  /** 이번 잠금 하나의 id. 해제와 회수는 이 값을 대조한다. */
  id: string;
}

function pidNamespace(): string | undefined {
  try {
    return process.platform === "linux" ? readlinkSync("/proc/self/ns/pid") : undefined;
  } catch {
    return undefined;
  }
}

/** 소유자가 살아 있는지 여기서 PID로 알 수 있는가. */
const samePids = (owner: LockOwner) => owner.host === hostname() && (owner.pidNs === undefined || owner.pidNs === pidNamespace());

/** 소유자 기록이 아직 없는 잠금을 버려진 것으로 볼 때까지 (mkdir 직후 기록을 쓰기 전에 죽은 경우). */
const OWNERLESS_STALE_MS = 10_000;

function readOwner(lock: string): LockOwner | undefined {
  try {
    const o = JSON.parse(readFileSync(join(lock, "owner.json"), "utf8")) as LockOwner;
    return typeof o.pid === "number" && typeof o.id === "string" ? o : undefined;
  } catch {
    return undefined;
  }
}

/** 끝났지만 부모가 거두지 않은 프로세스인가. init이 고아를 거두지 않는 컨테이너에서는 죽은 워커가 이렇게 남는다. */
function isZombie(pid: number): boolean {
  if (process.platform !== "linux") return false;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    return /^[ZX]/.test(stat.slice(stat.lastIndexOf(")") + 2));
  } catch {
    return false;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch (e) {
    // EPERM: 살아 있지만 신호를 보낼 권한이 없다
    if ((e as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  return !isZombie(pid);
}

const ageOf = (dir: string): number => {
  try {
    return Date.now() - statSync(dir).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * 잠금 디렉터리를 잡는다. 소유자를 먼저 적은 임시 디렉터리를 제자리로 rename한다:
 * 비어 있지 않은 디렉터리 위로는 rename이 실패하므로 잡기는 원자적이고, 소유자 없이 잡힌 잠금은 생기지 않는다.
 */
function acquire(lock: string): LockOwner | undefined {
  const me: LockOwner = { pid: process.pid, host: hostname(), pidNs: pidNamespace(), id: randomUUID() };
  const tmp = `${lock}.${me.id}.tmp`;
  mkdirSync(tmp, { recursive: true });
  writeFileSync(join(tmp, "owner.json"), JSON.stringify(me));
  try {
    renameSync(tmp, lock);
    return me;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    rmSync(tmp, { recursive: true, force: true });
    if (code === "ENOTEMPTY" || code === "EEXIST" || code === "EISDIR" || code === "EPERM") return undefined;
    throw e;
  }
}

/**
 * 잠금 디렉터리를 지운다. 먼저 자기만 아는 이름으로 rename해 자리에서 한 번에 치운다:
 * 안의 파일부터 지우면 잠시 빈 디렉터리가 남고, 다른 프로세스의 잡기(rename)가 그 위로 들어와 서로 엉킨다.
 */
function discard(dir: string): void {
  const tomb = `${dir}.${randomUUID()}.gone`;
  try {
    renameSync(dir, tomb);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw e;
  }
  rmSync(tomb, { recursive: true, force: true });
}

/** 내가 잡은 잠금일 때만 지운다. 살아 있는 소유자의 잠금은 누구도 회수하지 않으므로, 확인 뒤 지우기 사이에 바뀌지 않는다. */
function release(lock: string, me: LockOwner): void {
  if (readOwner(lock)?.id === me.id) discard(lock);
}

/**
 * 잠금이 버려졌는가: 같은 호스트의 소유자 프로세스가 죽었다. 살아 있는 소유자는 오래 쥐고 있어도(멈춰 있어도) 버려진 것이 아니다.
 * 다른 호스트나 다른 PID 네임스페이스(샌드박스)의 잠금은 살았는지 알 수 없어 회수하지 않는다 (공유 파일 시스템에서 여러 호스트가 함께 쓰는 것은 지원하지 않는다).
 * 소유자 기록이 없는 잠금(예전 버전이 남긴 것)은 오래됐을 때만.
 */
function staleOwner(lock: string): { owner: LockOwner | undefined } | undefined {
  if (!existsSync(lock)) return undefined;
  const owner = readOwner(lock);
  if (!owner) return ageOf(lock) > OWNERLESS_STALE_MS ? { owner } : undefined;
  if (!samePids(owner)) return undefined;
  return pidAlive(owner.pid) ? undefined : { owner };
}

/**
 * 잠금 lock의 인스턴스 id(죽은 소유자의 것)를 지운다. 지웠으면 true.
 *
 * 그 인스턴스를 지울 권리는 "lock.reclaim-<id>" 잠금을 잡은 한 프로세스에게만 있다. 소유자는 죽었으므로
 * 이 잠금을 쥔 동안 자리에 있는 인스턴스는 바뀌지 않는다: 확인한 잠금과 지우는 잠금이 늘 같다.
 * 늦게 온 쪽은 자리에 다른 인스턴스(새 소유자)가 있으면 아무것도 지우지 않는다.
 * reclaim-<id>를 쥔 프로세스가 죽으면 그 잠금도 같은 방식으로 치운다 (한 단계 아래).
 */
function removeInstance(lock: string, id: string | undefined): boolean {
  const sub = `${lock}.reclaim-${id ?? "none"}`;
  const me = acquire(sub);
  if (!me) {
    reclaimIfStale(sub);
    return false;
  }
  try {
    if (!existsSync(lock) || readOwner(lock)?.id !== id) return false;
    discard(lock);
    return true;
  } finally {
    release(sub, me);
  }
}

/** 버려진 잠금(같은 호스트에서 소유자가 죽음)을 회수한다. 살아 있는 소유자의 잠금은 오래 쥐고 있어도 빼앗지 않는다. */
function reclaimIfStale(lock: string): void {
  const stale = staleOwner(lock);
  if (stale) removeInstance(lock, stale.owner?.id);
}

/** 디렉터리 잠금: 소유자를 적은 채 원자적으로 잡고(acquire), 버려진 것만 회수하고, 자기 것만 푼다. */
export function withDirLock<T>(lock: string, fn: () => T, timeoutMs = 70_000): T {
  // 같은 프로세스 안에서 이미 쥐고 있으면 그대로 실행한다 (자기 잠금을 기다리다 막히지 않게).
  if (HELD.has(lock)) return fn();
  mkdirSync(dirname(lock), { recursive: true });
  const wait = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  let me: LockOwner | undefined;
  for (;;) {
    me = acquire(lock);
    if (me) break;
    reclaimIfStale(lock);
    if (Date.now() > deadline) {
      const owner = readOwner(lock);
      throw new Error(
        `could not lock ${lock}` +
          (owner
            ? ` (held by pid ${owner.pid} on ${owner.host}; if that process is gone, run ${mshCommand("unlock")})`
            : ` (no owner recorded; if no msh is running, run ${mshCommand("unlock")})`),
      );
    }
    Atomics.wait(wait, 0, 0, 5);
  }
  HELD.add(lock);
  try {
    return fn();
  } finally {
    HELD.delete(lock);
    release(lock, me);
  }
}

export function holdsDirLock(path: string): boolean {
  return HELD.has(path);
}

export function unlockDirs(paths: string[]): string | undefined {
  let removed: string | undefined;
  for (const lock of paths) {
    if (!existsSync(lock)) continue;
    const owner = readOwner(lock);
    if (owner && samePids(owner) && pidAlive(owner.pid)) {
      throw new Error(`the lock ${lock} is held by pid ${owner.pid}, which is still running; nothing removed`);
    }
    // 소유자 기록이 없는 잠금은 이 버전이 만들지 않는다 (예전 버전이나 손으로 만든 것). 막 생긴 것이면 두고 본다.
    if (!owner && ageOf(lock) <= OWNERLESS_STALE_MS) throw new Error(`the lock ${lock} has no owner recorded and was just created; nothing removed`);
    if (!removeInstance(lock, owner?.id)) throw new Error(`the lock ${lock} changed or is being cleared by another msh; try again`);
    removed ??= owner ? `pid ${owner.pid} on ${owner.host}` : "unknown owner";
  }
  return removed;
}
