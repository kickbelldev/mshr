/** 모인 결과를 표로. 평균으로 덮지 않고 차례마다의 값도 적는다: 몇 번 안 돌린 값이라 흩어진 정도를 봐야 한다. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const resultsIn = (dir) => (existsSync(dir) ? readdirSync(dir) : []).map((name) => join(dir, name, "result.json")).filter((path) => existsSync(path)).map((path) => JSON.parse(readFileSync(path, "utf8")));

export const median = (list) => {
  const s = [...list].sort((a, b) => a - b);
  return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN;
};
const time = (s) => (s < 60 ? `${Math.round(s)}초` : `${Math.floor(s / 60)}분 ${String(Math.round(s % 60)).padStart(2, "0")}초`);
const k = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${Math.round(n / 1e3)}k`);
const each = (list, show) => (list.length > 1 ? `${show(median(list))} (${list.map(show).join(", ")})` : list.length ? show(list[0]) : "-");
/** 끊긴 일은 끊기기 전까지 쓴 시간도 더한다: 방식마다 끊긴 때가 달라, 이어받은 뒤만 보면 많이 해 놓고 끊긴 쪽이 빨라 보인다. */
const whole = (r) => r.seconds + (r.before?.seconds ?? 0);
const row = (...cells) => `| ${cells.join(" | ")} |`;
const percent = (n) => `${(n * 100).toFixed(1).replace(/\.0$/, "")}%`;

export function report(results, tasks, arms) {
  const good = results.filter((r) => !r.broken);
  const out = [];
  for (const agent of [...new Set(good.map((r) => r.agent))].sort()) {
    const mine = good.filter((r) => r.agent === agent);
    out.push(`## ${agent} (${[...new Set(mine.map((r) => [r.model, r.effort].filter(Boolean).join(", ")))].join(" / ")})`, "", "여러 번이면 가운데 값이고, 괄호 안은 차례마다의 값.", ...(mine.some((r) => r.before) ? ["끊긴 일의 시간은 끊기기 전까지 쓴 시간을 더한 것이고, 비용과 토큰은 이어받은 뒤의 것만이다."] : []), "");
    const money = mine.some((r) => r.usd !== undefined);
    out.push(row("일", "방식", "횟수", "걸린 시간", ...(money ? ["비용"] : []), "새로 읽은 토큰", "다시 읽은 토큰", "쓴 토큰", "맞은 검사", "모두 맞음"), row(...Array(money ? 10 : 9).fill("---")));
    for (const [id, task] of Object.entries(tasks)) for (const [arm, { title }] of Object.entries(arms)) {
      const rs = mine.filter((r) => r.task === id && r.arm === arm).sort((a, b) => a.rep - b.rep);
      if (!rs.length) continue;
      out.push(row(task.title, title, rs.length, each(rs.map(whole), time), ...(money ? [each(rs.map((r) => r.usd ?? NaN), (n) => `$${n.toFixed(2)}`)] : []),
        each(rs.map((r) => r.tokens?.input ?? NaN), k), each(rs.map((r) => r.tokens?.cached ?? NaN), k), each(rs.map((r) => r.tokens?.output ?? NaN), k), each(rs.map((r) => r.score), percent), `${rs.filter((r) => r.perfect).length}/${rs.length}`));
    }
    const auto = mine.filter((r) => r.arm === "auto");
    if (auto.length) {
      out.push("", "### 깔아만 두었을 때 에이전트가 고른 것", "", row("일", "차례", "스킬을 읽음", "그래프를 씀"), row(...Array(4).fill("---")));
      for (const r of auto) out.push(row(tasks[r.task].title, r.rep, r.readSkill ? "예" : "아니요", r.usedGraph ? `예 (에이전트 작업 ${r.graph.agentNodes})` : "아니요"));
    }
    const graphs = mine.filter((r) => r.arm === "mshr" || r.usedGraph);
    if (graphs.length) {
      out.push("", "### 그래프를 쓴 실행의 시간이 간 곳", "", row("일", "방식", "차례", "작업(에이전트)", "그대로 쓴 작업", "첫 일까지", "일한 시간", "함께 돈 수", "리드를 기다림", "실패 뒤 멈춤", "마무리", "가장 긴 사슬", "다시 한 일", "그중 실패 없이"), row(...Array(14).fill("---")));
      for (const r of graphs.sort((a, b) => Object.keys(tasks).indexOf(a.task) - Object.keys(tasks).indexOf(b.task) || a.rep - b.rep)) {
        const g = r.graph;
        if (!g?.worked) { out.push(row(tasks[r.task].title, arms[r.arm].title, r.rep, g ? `${g.nodes}` : "그래프를 쓰지 않음", ...Array(10).fill("-"))); continue; }
        out.push(row(tasks[r.task].title, arms[r.arm].title, r.rep, `${g.nodes} (${g.agentNodes})`, g.reused ?? 0, time(g.planning), time(g.working), g.together, time(g.waitingForLead), time(g.waitingAfterFailure), time(g.wrapUp), time(g.longestChain), `${g.reruns}번 ${time(g.rerunSeconds)}`, `${g.unpromptedReruns}번`));
      }
    }
    const missed = new Map();
    for (const r of mine) for (const m of r.missed) {
      const key = `${r.task}\t${r.arm}\t${m.name.replace(/^C-\d+ /, "")}`;
      missed.set(key, (missed.get(key) ?? 0) + 1);
    }
    if (missed.size) {
      out.push("", "### 틀린 것", "", row("일", "방식", "검사", "번"), row("---", "---", "---", "---"));
      for (const [key, n] of [...missed].sort()) { const [task, arm, name] = key.split("\t"); out.push(row(tasks[task].title, arms[arm].title, name, n)); }
    }
    out.push("");
  }
  const broken = results.filter((r) => r.broken);
  if (broken.length) out.push("## 세지 않은 차례", "", ...broken.map((r) => `- ${r.agent} ${r.task} ${r.arm} ${r.rep}: ${r.broken}`), "");
  return out.join("\n");
}
