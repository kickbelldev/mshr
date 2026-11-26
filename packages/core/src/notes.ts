import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Store } from "./store.js";

/**
 * 역할 노트: 같은 역할(frontend, backend...)끼리 공유하는 컨벤션과 결정.
 * 그 역할의 작업을 받을 때마다 최근 내용이 함께 전달된다.
 */
const dir = (store: Store) => join(store.dir, "notes");
const file = (store: Store, role: string) => join(dir(store), `${role.replace(/[^a-zA-Z0-9_-]/g, "_")}.md`);

export function addNote(store: Store, role: string, text: string, by = "lead"): void {
  mkdirSync(dir(store), { recursive: true });
  appendFileSync(file(store, role), `- (${by}, ${new Date().toISOString().slice(0, 16)}) ${text.trim().replace(/\n/g, "\n  ")}\n`);
}

/** 역할 노트의 최근 부분 (기본 2000자). 없으면 빈 문자열. */
export function readNotes(store: Store, role: string, maxChars = 2000): string {
  const path = file(store, role);
  if (!existsSync(path)) return "";
  const text = readFileSync(path, "utf8");
  if (text.length <= maxChars) return text.trimEnd();
  const cut = text.slice(-maxChars);
  return `...\n${cut.slice(cut.indexOf("\n- ") + 1)}`.trimEnd();
}
