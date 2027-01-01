import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { replaceFile } from "@mshr/core";
import { workDir, type Work } from "./works.js";

/**
 * 어디에서 고칠지 에이전트가 정하는 일(Work.apart)에서, worktree로 옮겨 달라고 한 것. 적는 쪽은 에이전트가 부르는 msh worktree이고,
 * 옮기는 쪽은 앱이라 작업의 폴더에 둔 파일로 만난다: 도는 에이전트는 일하는 폴더를 바꾸지 못하고, 에이전트의 셸은 저장소의 .git에 쓰지 못할 수 있다.
 */
export interface WorktreeAsk {
  /** 사용자에게 보일 까닭. 에이전트가 사용자의 말로 쓴다. */
  why: string;
}

const fileOf = (id: string) => join(workDir(id), "worktree-ask.json");

/** 에이전트가 아직 정할 수 있는가. 옮기고 나면 그 일은 끝까지 worktree에서 한다. */
export const canChoose = ({ apart, trees }: Pick<Work, "apart" | "trees">): boolean => apart === "auto" && !trees?.length;

export const askWorktree = (id: string, why: string): void => replaceFile(fileOf(id), JSON.stringify({ why } satisfies WorktreeAsk) + "\n");

/** 아직 옮기지 않은 부탁. */
export function worktreeAsk(work: Pick<Work, "id" | "apart" | "trees">): WorktreeAsk | undefined {
  const file = fileOf(work.id);
  if (!canChoose(work) || !existsSync(file)) return undefined;
  try {
    const { why } = Object(JSON.parse(readFileSync(file, "utf8"))) as Partial<WorktreeAsk>;
    return { why: typeof why === "string" ? why : "" };
  } catch {
    return { why: "" };
  }
}

export const dropWorktreeAsk = (id: string): void => rmSync(fileOf(id), { force: true });
