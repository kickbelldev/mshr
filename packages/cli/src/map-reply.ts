import { Refusal, replyAsUser, Store, type UserReply } from "@mshr/core";
import type { MapReplyArgs, MapReplyStatus } from "@mshr/ui";
import { isAbsolute } from "node:path";

export type Replier = (args: unknown) => { status: MapReplyStatus; message: string };

const isText = (v: unknown): v is string => typeof v === "string";

function readReply(value: unknown): UserReply | undefined {
  const r = (value ?? {}) as Record<string, unknown>;
  if (!isText(r.text)) return undefined;
  if (r.kind === "answer") return isText(r.message) ? { kind: r.kind, message: r.message, text: r.text } : undefined;
  if (r.kind !== "approve" && r.kind !== "reject") return undefined;
  if (!isText(r.node) || !isText(r.ask) || (r.choice !== undefined && !isText(r.choice))) return undefined;
  return { kind: r.kind, node: r.node, ask: r.ask, text: r.text, ...(r.choice !== undefined ? { choice: r.choice } : {}) };
}

/**
 * 지도 화면에서 온 사용자의 답을 기록한다 (MCP 화면과 msh map --serve가 함께 쓴다).
 * 최근 프로젝트로 넘어가지 않는다: 화면이 보여 주던 대상이 빠졌으면 거절한다.
 */
export const createReplier = (startWorker: (store: Store, plan: string) => void): Replier => (args) => {
  const { cwd, graph, plan, reply: raw } = (args ?? {}) as Partial<Record<keyof MapReplyArgs, unknown>>;
  const reply = readReply(raw);
  if (!isText(cwd) || !isAbsolute(cwd) || !isText(graph) || !isText(plan) || !reply) return { status: "failed", message: "malformed reply" };
  try {
    const store = Store.open(cwd, graph && graph !== "main" ? graph : undefined);
    if (!store) return { status: "changed", message: "the graph is gone" };
    const { reasked } = replyAsUser(store, plan, reply);
    startWorker(store, plan);
    return reasked ? { status: "changed", message: "files changed after the question was asked, so it is checked and asked again" } : { status: "recorded", message: "recorded" };
  } catch (error) {
    return { status: error instanceof Refusal ? "changed" : "failed", message: error instanceof Error ? error.message : String(error) };
  }
};
