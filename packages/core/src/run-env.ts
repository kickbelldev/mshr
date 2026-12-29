import { sha256 } from "./file-chunks.js";
import type { NodeSpec } from "./types.js";

/**
 * 노드의 명령이 받는 환경. 실행(exec.ts)과 캐시 키(hash.ts)가 같은 값을 보도록 여기서만 만든다.
 * 일반 명령이 실행하는 CLI와 테스트가 부모의 그래프를 열지 않게 하고, 헤드리스 에이전트에게는 워커가 지금 도는 그래프를 준다 (engine.ts).
 * 명시한 node.env는 둘 다 존중한다.
 */
export function nodeEnv(node: NodeSpec): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (node.run !== undefined) {
    delete env.MSHR_GRAPH;
    delete env.MSHR_ROOT;
    delete env.MSHR_DIR;
  }
  return { ...env, ...node.env };
}

/** envInputs에 적은 변수마다 [이름, 값의 해시]. 값은 비밀일 수 있어 그대로 남기지 않는다. 없는 변수는 null. */
export function hashEnvInputs(node: NodeSpec): [string, string | null][] {
  const env = nodeEnv(node);
  return [...new Set(node.envInputs ?? [])].sort().map((name) => {
    const value = env[name];
    return [name, value === undefined ? null : sha256(value)];
  });
}

/** 셸이 스스로 정하거나 어디서나 있는 변수. 결과를 가르는 값으로 보지 않는다. */
const AMBIENT_VARS = new Set(["HOME", "IFS", "LINENO", "OLDPWD", "OPTARG", "OPTIND", "PATH", "PPID", "PWD", "RANDOM", "SECONDS", "SHELL", "TMPDIR", "USER"]);

/**
 * 명령이 $이름으로 읽는데 env에도 envInputs에도 없는 변수 (어림).
 * 작은따옴표 안, 명령이 직접 정한 변수, msh가 주는 MSHR_*는 뺀다. 스크립트가 안에서 읽는 변수는 알 수 없다.
 */
export function undeclaredVars(node: NodeSpec): string[] {
  const blankEscapes = (text: string) => text.replace(/\\[^]/g, " ");
  const text = (node.run ?? "").replace(/"(?:\\[^]|[^"\\])*"|'[^']*'|\\[^]/g, (m) => (m.startsWith('"') ? blankEscapes(m) : " "));
  const known = new Set([...AMBIENT_VARS, ...Object.keys(node.env ?? {}), ...(node.envInputs ?? [])]);
  for (const m of text.matchAll(/(?:^|[\s;&|(])([A-Za-z_]\w*)\+?=|\bfor\s+([A-Za-z_]\w*)/g)) known.add((m[1] ?? m[2])!);
  for (const m of text.matchAll(/\bread\s+([^;&|\n]+)/g)) for (const name of m[1]!.split(/\s+/)) known.add(name);
  const used = [...text.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1]!);
  return [...new Set(used)].filter((name) => !known.has(name) && !name.startsWith("MSHR_"));
}
