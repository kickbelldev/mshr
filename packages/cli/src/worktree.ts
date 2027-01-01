import { deriveState, graphName, Store } from "@mshr/core";
import { askWorktree, canChoose, canPart, placeOfWork, placesOf, readWork, workIdOf } from "@mshr/project";
import { UsageError } from "./input.js";

/**
 * msh worktree "<까닭>": 앱에서 맡긴 일을 사용자의 폴더가 아니라 worktree에서 하겠다고 알린다.
 * 여기서는 적기만 한다. 에이전트가 차례를 마치면 앱이 worktree를 만들고 거기서 이어서 시킨다 (@mshr/project의 worktree-ask.ts).
 */
export async function worktreeCommand(why: string, out: (text: string, data: unknown) => void): Promise<number> {
  const work = readWork(workIdOf(graphName()) ?? "");
  if (!work) throw new UsageError("msh worktree is for work started in the mshr app. In a graph of your own, org: { isolation: worktree } gives each agent a worktree");
  const places = placesOf(work);
  if (!canChoose(work)) {
    throw new UsageError(work.trees?.length ? `this work is already in its own worktree: ${places[0]}` : "the user chose to have this work done in their own folder. Go on there");
  }
  if (!why.trim()) throw new UsageError(`say why in one short sentence, in the user's language: msh worktree "<why>"`);
  if (!(await Promise.all(places.map((place) => canPart(place, process.env)))).includes(true)) {
    throw new UsageError("a worktree needs a Git repository with a commit, and this folder is not one. Go on in the user's folder");
  }
  const { cwd, graph } = placeOfWork(work);
  const busy = [...deriveState(new Store(cwd, graph).events()).nodes].filter(([, { status }]) => status === "claimed" || status === "running").map(([id]) => id);
  if (busy.length) throw new UsageError(`these steps are being worked on in the user's folder: ${busy.join(", ")}. Finish them or put them back first (msh release, msh stop)`);
  askWorktree(work.id, why.trim());
  out("noted. Do not edit anything now: end your turn, and the app starts you again in the worktree", { ok: true });
  return 0;
}
