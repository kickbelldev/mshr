import { statSync } from "node:fs";
import { join } from "node:path";
import { hashInputs, inputPaths } from "./hash.js";
import type { NodeSpec } from "./types.js";

function stamps(root: string, patterns: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const file of inputPaths(root, patterns)) {
    const s = statSync(join(root, file), { bigint: true, throwIfNoEntry: false });
    if (s) out.set(file, `${s.ino}:${s.size}:${s.mtimeNs}`);
  }
  return out;
}

/** 두 목록에서 값이 다르거나 한쪽에만 있는 파일. */
export function differing(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter((f) => before.get(f) !== after.get(f));
}

/**
 * run 노드가 도는 동안 입력 파일이 바뀌는지 지켜본다. 캐시 키는 시작할 때의 내용으로 만들므로,
 * 도중에 바뀐 파일을 읽은 결과를 그 키로 저장하면 다음 실행이 틀린 성공을 재사용한다.
 * 내용 해시로는 키를 만든 뒤의 변경을, 수정 시각으로는 바꿨다가 되돌린 변경을 찾는다.
 * 노드가 스스로 쓰는 파일(outputs)은 뺀다. 돌려주는 함수는 바뀐 파일의 정렬된 목록을 준다.
 */
export function watchInputs(root: string, node: NodeSpec, keyed: [string, string][]): () => string[] {
  const patterns = node.inputs ?? [];
  if (patterns.length === 0) return () => [];
  const before = stamps(root, patterns);
  return () => {
    let changed = differing(before, stamps(root, patterns));
    try {
      changed.push(...differing(new Map(keyed), new Map(hashInputs(root, patterns))));
    } catch (e) {
      // 목록을 읽은 뒤 지워지거나 읽을 수 없게 된 파일: 같은 입력이라고 확인할 수 없다.
      changed.push((e as NodeJS.ErrnoException).path ?? "unreadable input");
    }
    if (changed.length > 0 && node.outputs) {
      const own = new Set(inputPaths(root, node.outputs));
      changed = changed.filter((f) => !own.has(f));
    }
    return [...new Set(changed)].sort();
  };
}
