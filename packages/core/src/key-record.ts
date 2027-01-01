import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FileHashes, KeyMaterial } from "./hash.js";
import type { Store } from "./store.js";

/**
 * 노드가 왜 돌았는지(또는 왜 캐시로 넘어갔는지)를 남겨 두고 msh why로 보여 준다.
 * 판단하는 순간에 이유를 적어 두는 것이 나중에 되짚는 것보다 정확하다 (그 사이 파일이 또 바뀔 수 있다).
 */
export type KeyDecision = "ran" | "cached" | "handed-over" | "asked";

export interface KeyRecord {
  key: string;
  material: KeyMaterial;
  decision: KeyDecision;
  reasons: string[];
  /** 지난번에 끝낸 뒤 고쳐진 산출물. 다시 돌 때 이 내용을 지키라고 에이전트에게 알린다. */
  edited?: string[];
  /** 리뷰(reviewOf): 맡길 때 리뷰할 파일의 내용. 끝난 뒤 바뀌었는지 견준다 (outdated.ts). */
  reviewed?: FileHashes;
  at: string;
}

const recordPath = (store: Store, id: string) => join(store.runDir(id), "key.json");

export function readKeyRecord(store: Store, id: string): KeyRecord | null {
  const p = recordPath(store, id);
  if (!existsSync(p)) return null;
  try {
    return JSON.parse(readFileSync(p, "utf8")) as KeyRecord;
  } catch {
    return null;
  }
}

export function writeKeyRecord(store: Store, id: string, rec: Omit<KeyRecord, "at">): void {
  writeFileSync(recordPath(store, id), JSON.stringify({ ...rec, at: new Date().toISOString() }) + "\n");
}

const MAX_FILES = 8;

/** 파일 목록을 앞의 몇 개만 보여 준다. */
export function listFiles(files: string[]): string {
  return `${files.slice(0, MAX_FILES).join(", ")}${files.length > MAX_FILES ? ` and ${files.length - MAX_FILES} more` : ""}`;
}

/** 두 키 재료에서 내용이 다른 입력 파일. */
export const changedInputs = (before: KeyMaterial, after: KeyMaterial): string[] => changedFiles(before.inputs, after.inputs);

/** 두 목록에서 내용이 다른 파일과, 어떻게 다른지. */
export function changedFiles(before: FileHashes, after: FileHashes): string[] {
  const was = new Map(before);
  const now = new Map(after);
  const files: string[] = [];
  for (const [f, h] of now) {
    if (!was.has(f)) files.push(`${f} (added)`);
    else if (was.get(f) !== h) files.push(`${f} (modified)`);
  }
  for (const f of was.keys()) if (!now.has(f)) files.push(`${f} (removed)`);
  return files;
}
