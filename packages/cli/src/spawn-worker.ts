import { requestWorker, type Store } from "@mshr/core";
import { spawn } from "node:child_process";
import { stripClientEnv } from "./connectors.js";

/** 필요하면 워커를 띄운다 (판단은 core의 requestWorker). 프로젝트와 그래프를 인자로 넘긴다: 화면 서버는 자기 환경과 다른 그래프를 다룬다. */
export function spawnWorker(cli: string, store: Store, plan: string | undefined, warn: (message: string) => void = () => {}): void {
  if (!plan) return;
  const { start, warning } = requestWorker(store, plan);
  if (warning) warn(`worker not started: ${warning}`);
  if (!start) return;
  const args = [cli, "-C", store.root, "-g", store.graph ?? "main", "__worker", plan];
  spawn(process.execPath, args, { cwd: store.root, env: stripClientEnv(), detached: true, stdio: "ignore" }).unref();
}
