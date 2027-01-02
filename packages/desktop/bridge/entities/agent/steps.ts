import { physical } from "@mshr/core";
import { writesIn } from "./shell-writes.js";

/** 에이전트가 한 일. 어느 에이전트의 기록에서 읽었든(claude-steps.ts, codex-steps.ts) 화면은 이 모양만 안다. */
export type How = "read" | "search" | "write" | "edit" | "run" | "other";
export interface Did {
  kind: "did";
  /** 이 호출의 번호 */
  call: string;
  how: How;
  /** 무엇을: 파일, 명령, 찾은 말 */
  what: string;
  /** 고친 글: 전과 후 */
  change?: [old: string, now: string][];
  /** 고친 파일의 절대 경로 */
  at?: string;
  /** 명령이면 쓰겠다고 적은 파일. 정말 바뀌었는지는 바뀐 코드와 견줘야 안다. */
  writes?: { at: string; name: string }[];
  /** open: 아직 결과가 없다. */
  state: "open" | "done" | "failed";
  /** 허락이 없거나 해서 시작도 하지 못했다. 실패한 명령과 다르다. */
  refused?: true;
  output?: string;
}
export type Step = { kind: "said"; text: string } | Did;

/** 태스크마다 고친 파일(절대 경로). 명령이 쓰겠다고 적은 파일도 들어 있어, 바뀐 코드와 견줘서 쓴다. */
export type Wrote = ReadonlyMap<string, ReadonlySet<string>>;

/** 경로를 짧게 부르는 법. label이 비어 있으면 그 폴더 안의 경로만 적는다. */
export type Folders = { path: string; label: string }[];

export function short(path: string, folders: Folders): string {
  const folder = folders.find((folder) => path.startsWith(`${folder.path}/`));
  return folder ? (folder.label && `${folder.label}/`) + path.slice(folder.path.length + 1) : path;
}

/** 셸 명령 한 번. cwd: 시작한 폴더. */
export function ranIn(command: string, cwd: string | undefined, folders: Folders): Pick<Did, "how" | "what" | "writes"> {
  const writes = writesIn(command, cwd).files.map((path) => ({ at: physical(path), name: short(path, folders) }));
  return { how: "run", what: hidden(command), ...(writes.length ? { writes } : {}) };
}
/** 이 일로 고친 파일. 실패한 명령도 그 전까지는 썼을 수 있다. */
export const wroteBy = (did: Did): string[] => [...(did.at && did.state === "done" ? [did.at] : []), ...(did.refused ? [] : did.writes ?? []).map(({ at }) => at)];

/** 한 번에 남겨 두는 출력. 앞과 뒤가 중요하고 가운데는 버려도 된다. */
const OUTPUT = 24_000;
export const kept = (text: string) => (text.length > OUTPUT ? `${text.slice(0, OUTPUT / 3)}\n…\n${text.slice(-OUTPUT * 2 / 3)}` : text);

/** 배정 번호는 이 태스크를 끝낼 수 있는 값이라 화면에 두지 않는다. */
export const hidden = (command: string) => command.replace(/(--claim[= ]+)\S+/g, "$1…");

/** 맡긴 말(core의 buildPrompt)의 첫 줄이 어느 태스크인지 말해 준다. */
export const taskIn = (prompt: unknown) => /^You are running one step \("([^"]+)"/m.exec(String(prompt ?? ""))?.[1];

/** 태스크를 끝내면서 다음 것을 받는 명령. 다른 명령이 우연히 같은 글을 찍은 것과 구별한다. */
const GOES_ON = /(^|[\s/])msh(\.mjs)?\s[^]*\bdone\s[^]*--next\b/;
/** 서브에이전트가 이 일로 다음 태스크를 스스로 가져갔으면(msh done --next) 그 태스크. 명령의 출력에 맡긴 말과 같은 첫 줄이 있다. */
export const takenBy = (did: Did) => (did.how === "run" && did.state === "done" && GOES_ON.test(did.what) ? taskIn(did.output) : undefined);

/** 배정을 받는 명령과, 그 출력에 있는 끝내는 명령 (cli의 commands-agent.ts). 서브에이전트에게 줄 배정(--json)에는 이 줄이 없다. */
const TAKES = /(^|[\s/])msh(\.mjs)?\s[^]*\bnext\b/;
const MINE = /^when finished: [^\n]*\bdone (\S+) --claim/m;
const ENDS = /(?:^|[\s/])msh(?:\.mjs)?\s(?:-\S+\s+\S+\s+)*(?:done|fail|release)\s+(\S+)/g;
/** 리드가 이 일로 태스크를 직접 맡았거나(msh next) 하던 것(now)을 내려놓았으면 이제 하는 태스크. 그대로면 undefined. */
export function heldAfter(did: Did, now: string | undefined): { task?: string } | undefined {
  if (did.how !== "run" || did.refused) return undefined;
  const task = did.state === "done" && TAKES.test(did.what) ? MINE.exec(did.output ?? "")?.[1] : undefined;
  if (task !== undefined) return { task };
  return now !== undefined && [...did.what.matchAll(ENDS)].some(([, id]) => id === now) ? {} : undefined;
}

export function parsed(line: string): Record<string, any> | undefined {
  try {
    return JSON.parse(line) as Record<string, any>;
  } catch {
    return undefined; // 다른 글이 섞였거나 잘린 줄
  }
}
