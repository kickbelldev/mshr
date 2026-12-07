import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { claimForClient, mshCommand, projectRoot, type Store } from "@mshr/core";
import { CONNECTORS, connectorFor, detectClient } from "./connectors.js";
import { UsageError } from "./input.js";

type Out = (text: string, data: unknown) => void;

/**
 * msh next --all: 리드 몫으로 준비된 노드를 모두 쥐고, 노드마다 그 클라이언트의 서브에이전트를 띄울 값을 돌려준다.
 * 클라이언트를 먼저 확인한다: 모르는 이름이면 아무것도 쥐지 않는다.
 */
export function nextForClient(store: Store, given: string | undefined, limitArg: string | undefined, subagent: string | undefined, out: Out): number {
  const name = given ?? detectClient();
  if (!name) {
    throw new UsageError(`--all hands nodes to your client's subagents: give --client ${Object.keys(CONNECTORS).join("|")} (or set MSHR_CLIENT)`);
  }
  let connector;
  try {
    connector = connectorFor(name);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const limit = limitArg === undefined ? undefined : Number(limitArg);
  if (limitArg !== undefined && (!/^\d+$/.test(limitArg) || !Number.isSafeInteger(limit))) {
    throw new UsageError("--limit must be a non-negative integer");
  }
  if (subagent !== undefined && !subagent.trim()) throw new UsageError("--subagent needs a subagent type");
  // 프롬프트는 dispatch 안에 한 번만 싣는다 (클라이언트 도구 인자 그대로).
  const ctx = { root: store.root, ...(subagent !== undefined ? { subagent: subagent.trim() } : {}) };
  const tasks = claimForClient(store, connector.name, { limit }).map(({ prompt: _prompt, ...t }) => ({ ...t, dispatch: connector.dispatch({ ...t, prompt: _prompt }, ctx) }));
  if (tasks.length === 0) {
    out(limit === 0 ? "no subagent slots available" : "no agent node is ready", { client: connector.name, tasks: [] });
    return 0;
  }
  // 넘긴 뒤 어떻게 기다릴지는 클라이언트마다 다르다 (msh wait로 기다리거나, T3 Code처럼 턴을 끝내면 클라이언트가 깨운다): 커넥터가 정한다.
  const hint = connector.hint(tasks.length);
  const text = [
    `${tasks.length} node${tasks.length > 1 ? "s" : ""} for ${connector.name} subagents:`,
    ...tasks.flatMap((t) => ["", `## ${t.id}${t.model ? ` (model ${t.model})` : ""}: ${t.title}`, JSON.stringify(t.dispatch, null, 2)]),
    "",
    hint,
    `Each subagent finishes its node with msh done; if one stops without it, finish it yourself with its claim: ${mshCommand("done <id> --claim <claim> --summary \"...\"")}`,
  ].join("\n");
  out(text, { client: connector.name, tasks, hint });
  return 0;
}

/** msh connect [client]: 서브에이전트 정의를 프로젝트에 쓰고 사용법을 보여 준다. 다른 내용의 파일은 --replace 없이 덮지 않는다. */
export function connect(given: string | undefined, replace: boolean, out: Out): number {
  const detected = detectClient();
  if (!given) {
    const rows = Object.values(CONNECTORS).map((c) => `  ${c.name.padEnd(12)} ${c.description}${c.name === detected ? "  (this session)" : ""}`);
    out(["clients:", ...rows, "", `install one: ${mshCommand("connect")} <client>`].join("\n"), {
      clients: Object.values(CONNECTORS).map((c) => ({ name: c.name, description: c.description })),
      ...(detected ? { detected } : {}),
    });
    return 0;
  }
  let connector;
  try {
    connector = connectorFor(given);
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const root = projectRoot(process.cwd()) ?? process.cwd();
  const files: { path: string; state: "written" | "unchanged" | "kept" }[] = [];
  for (const [rel, content] of Object.entries(connector.setupFiles())) {
    const path = join(root, rel);
    const now = existsSync(path) ? readFileSync(path, "utf8") : undefined;
    if (now === content) files.push({ path: rel, state: "unchanged" });
    else if (now !== undefined && !replace) files.push({ path: rel, state: "kept" });
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content);
      files.push({ path: rel, state: "written" });
    }
  }
  const lines = files.map((f) =>
    f.state === "kept" ? `kept ${f.path} (it differs from the one msh writes; ${mshCommand(`connect ${connector.name} --replace`)} overwrites it)` : `${f.state} ${f.path}`,
  );
  out([...lines, "", connector.guide].join("\n"), { client: connector.name, root, files, guide: connector.guide });
  return 0;
}
