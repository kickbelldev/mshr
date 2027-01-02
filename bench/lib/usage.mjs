/** 에이전트가 찍은 기록에서 쓴 양을 읽는다. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const json = (line) => { try { return JSON.parse(line); } catch { return undefined; } };
const linesOf = (text) => text.split("\n").flatMap((line) => json(line) ?? []);
const LIMIT = /usage limit|rate.?limit|hit your .*limit|quota|out of credits|overloaded|not logged in|please run \/login|authentication|unauthorized|ECONN|ENOTFOUND/i;

/**
 * claude -p --output-format stream-json. 뒤에서 도는 서브에이전트가 끝날 때마다 결과 줄이 또 나온다.
 * 비용과 모델별 토큰은 그때까지의 합계(서브에이전트 포함)라 마지막 줄만 쓴다. 차례의 수는 줄마다 따로라 더한다.
 */
export function claudeUsage(text) {
  const events = linesOf(text);
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const results = events.filter((e) => e.type === "result");
  const last = results.at(-1);
  const who = { lead: new Map(), workers: new Map() };
  for (const e of events) {
    if (e.type !== "assistant" || !e.message?.usage) continue;
    const u = e.message.usage;
    who[e.parent_tool_use_id ? "workers" : "lead"].set(e.message.id, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0));
  }
  const sum = (map) => [...map.values()].reduce((a, b) => a + b, 0);
  const models = Object.values(last?.modelUsage ?? {});
  const add = (key) => models.reduce((n, m) => n + (m[key] ?? 0), 0);
  const failed = last?.is_error ? String(last.result ?? last.errors?.join("\n") ?? last.subtype) : undefined;
  return {
    finished: !!last && !last.is_error,
    ...(failed ? { error: failed.slice(0, 300) } : {}),
    /** 에이전트의 일이 아니라 계정이나 연결 탓에 멈췄다: 결과로 세지 않는다. */
    ...(!last ? { broken: "no result" } : failed && LIMIT.test(failed) ? { broken: failed.slice(0, 200) } : {}),
    usd: last?.total_cost_usd,
    tokens: last ? { input: add("inputTokens") + add("cacheCreationInputTokens"), cached: add("cacheReadInputTokens"), output: add("outputTokens") } : undefined,
    models: Object.fromEntries(Object.entries(last?.modelUsage ?? {}).map(([k, m]) => [k, m.costUSD])),
    leadTurns: who.lead.size,
    workerTurns: who.workers.size,
    /** 모델이 차례마다 읽은 글의 합에서 리드가 읽은 몫. 나누는 데 든 비용을 어림하는 데 쓴다. */
    leadShare: sum(who.lead) / ((sum(who.lead) + sum(who.workers)) || 1),
    subagents: events.filter((e) => e.type === "assistant").flatMap((e) => e.message.content ?? []).filter((c) => c.type === "tool_use" && /^(Agent|Task)$/.test(c.name)).length,
    refused: results.flatMap((r) => r.permission_denials ?? []).map((d) => String(d.tool_input?.command ?? d.tool_name).slice(0, 120)),
    readSkill: events.filter((e) => e.type === "assistant" && !e.parent_tool_use_id).flatMap((e) => e.message.content ?? []).some((c) => c.type === "tool_use" && c.name === "Skill" && /task-graph/.test(JSON.stringify(c.input))),
    sawMshr: !!init && [...(init.plugins ?? []).map((p) => p.name), ...(init.skills ?? [])].some((n) => /mshr|task-graph/.test(n)),
    /** 이 방식에서 보인 플러그인과 스킬. 두 방식의 차이가 mshr뿐인지 나중에 확인한다. */
    saw: init ? { model: init.model, version: init.claude_code_version, plugins: (init.plugins ?? []).map((p) => p.name), skills: init.skills ?? [], mcp: (init.mcp_servers ?? []).map((m) => m.name) } : undefined,
  };
}

/** 그 폴더에서 일한 Codex의 대화들(서브에이전트는 따로 남는다). since: 이 시각(ms) 뒤에 시작한 것만. 끊긴 첫 대화는 같은 폴더에서 바로 앞에 끝나므로, 파일을 쓴 시각이 아니라 시작한 시각으로 가른다. */
export function codexThreads(dir, since, home = process.env.CODEX_HOME || join(homedir(), ".codex")) {
  const root = join(home, "sessions");
  if (!existsSync(root)) return [];
  return readdirSync(root, { recursive: true }).filter((f) => /rollout-.*\.jsonl$/.test(f)).map((f) => join(root, f))
    .filter((path) => statSync(path).mtimeMs >= since)
    .map((path) => linesOf(readFileSync(path, "utf8")))
    .filter((lines) => lines.find((l) => l.type === "session_meta")?.payload?.cwd === dir)
    .filter((lines) => Date.parse(lines.find((l) => l.type === "session_meta").timestamp) >= since);
}

/**
 * codex exec --json. 달러는 알려 주지 않는다. 리드가 찍는 합계에는 서브에이전트의 것이 없어, 대화마다 남은 기록의 마지막 합계를 더한다.
 */
export function codexUsage(text, threads) {
  const events = linesOf(text);
  const problem = events.findLast((e) => e.type === "turn.failed" || e.type === "error");
  const finished = events.some((e) => e.type === "turn.completed");
  const error = finished ? undefined : String(problem?.error?.message ?? problem?.message ?? "no result");
  const counts = threads.map((lines) => {
    const meta = lines.find((l) => l.type === "session_meta").payload;
    const totals = lines.filter((l) => l.type === "event_msg" && l.payload?.type === "token_count" && l.payload.info?.total_token_usage).map((l) => l.payload.info.total_token_usage);
    const u = totals.at(-1) ?? {};
    return { lead: !(meta.source?.subagent ?? meta.agent_path), turns: totals.length, input: (u.input_tokens ?? 0) - (u.cached_input_tokens ?? 0), cached: u.cached_input_tokens ?? 0, output: u.output_tokens ?? 0 };
  });
  const sum = (key, list = counts) => list.reduce((n, c) => n + c[key], 0);
  const lead = counts.filter((c) => c.lead);
  const read = (list) => sum("input", list) + sum("cached", list);
  return {
    finished,
    ...(error ? { error: error.slice(0, 300), ...(LIMIT.test(error) || error === "no result" ? { broken: error.slice(0, 200) } : {}) } : {}),
    tokens: { input: sum("input"), cached: sum("cached"), output: sum("output") },
    leadTurns: sum("turns", lead),
    workerTurns: sum("turns") - sum("turns", lead),
    leadShare: read(lead) / (read(counts) || 1),
    subagents: counts.length - lead.length,
    refused: events.filter((e) => e.item?.status === "declined").map((e) => String(e.item.command ?? e.item.type).slice(0, 120)),
    readSkill: events.some((e) => e.item?.type === "command_execution" && /(run-task-graph|skills\/\*+)\/SKILL\.md/.test(e.item.command)),
    sawMshr: threads.some((lines) => lines.some((l) => /run-task-graph/.test(JSON.stringify(l.payload ?? "")))),
  };
}
