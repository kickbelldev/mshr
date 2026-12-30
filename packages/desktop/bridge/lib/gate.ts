/**
 * 창이 백본에 붙는 문: 이 컴퓨터의 유닉스 소켓 하나. 무엇을 주고받는지는 모르고, 한 줄에 JSON 하나씩 나른다.
 * 소켓은 이 사용자만 열 수 있다. 여기로 들어온 말은 에이전트를 시작하고 파일을 고칠 수 있기 때문이다.
 */
import { replaceFile, withDirLock } from "@mshr/core";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { isAlive, runningNow, type Running } from "./processes.js";

const socketIn = (dir: string) => join(dir, "backbone.sock");

/** 백본의 자리를 차지한다. 상태 폴더마다 하나만 돈다. 이미 도는 것이 있으면 undefined이고, 차지했으면 내놓는 함수다. */
export function claim(dir: string): (() => void) | undefined {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "backbone.json");
  const inTurn = <T>(how: () => T) => withDirLock(`${file}.lock`, how);
  const holder = (): Running | undefined => {
    try {
      return JSON.parse(readFileSync(file, "utf8")) as Running;
    } catch {
      return undefined;
    }
  };
  const me = runningNow();
  const taken = inTurn(() => {
    if (isAlive(holder())) return false;
    // 앞의 것이 갑자기 죽었으면 소켓이 남아 있다.
    rmSync(socketIn(dir), { force: true });
    replaceFile(file, JSON.stringify(me) + "\n");
    return true;
  });
  return taken ? () => inTurn(() => {
    if (holder()?.pid === me.pid) for (const path of [socketIn(dir), file]) rmSync(path, { force: true });
  }) : undefined;
}

/** 붙은 창 하나로 가는 길. */
export interface Line {
  send: (message: object) => void;
  /** 보내던 것을 마저 보내고 끊는다. */
  end: () => void;
}
/** 그 창에서 온 것을 받는 쪽. */
export interface Listener { heard: (message: unknown) => void; gone: () => void }

/** 문을 연다. 창이 붙을 때마다 met을 부른다. 돌려주는 것은 문을 닫는 함수이고, 이미 붙은 창은 그대로 둔다. */
export function openGate(dir: string, met: (line: Line) => Listener): Promise<() => void> {
  const server = createServer((socket: Socket) => {
    const listener = met({ send: (message) => { if (socket.writable) socket.write(JSON.stringify(message) + "\n"); }, end: () => socket.end() });
    socket.on("error", () => {});
    socket.once("close", listener.gone);
    createInterface({ input: socket }).on("line", (line) => {
      if (!line.trim()) return;
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        return void socket.destroy();
      }
      listener.heard(message);
    }).on("error", () => {});
  });
  return new Promise((done, fail) => {
    // 소켓이 생기는 순간부터 다른 사용자가 열지 못하게 한다.
    const before = process.umask(0o177);
    server.once("error", (error) => { process.umask(before); fail(error); });
    server.listen(socketIn(dir), () => {
      process.umask(before);
      done(() => void server.close());
    });
  });
}
