import type { MapData } from "@mshr/core";

/**
 * msh map: 실행 기록을 한 장짜리 HTML로 그린다 (외부 파일·네트워크 없이 열린다).
 * 위에서부터 숫자 한 줄 → 의존 그래프 (왼쪽에서 오른쪽, 깊이별 열) → 노드별 시간 막대 → 고른 노드의 자세한 내용.
 */
export function renderMapHtml(data: MapData): string {
  // <script> 안에 넣는다: </script>와 줄 구분 문자(U+2028/9)를 끊지 않게 바꾼다.
  const json = JSON.stringify(data).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const title = `mshr map${data.graph ? ` · ${data.graph}` : ""}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
:root {
  --bg: #f6f7f9; --panel: #fff; --ink: #18212b; --muted: #5f6b77; --line: #d7dde3; --grid: #eceff2;
  --agent: #2f5d8a; --agent-soft: #dde7f2; --run: #4c5a66; --run-soft: #eef1f3;
  --ok: #2f7d55; --fail: #c0392b; --wait: #c9d4de; --cache: #a9b4bd; --work: #7b61a8; --patch: #b5651d; --focus: #d9980f;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --sans: system-ui, -apple-system, "Segoe UI", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #11171d; --panel: #18212a; --ink: #e4eaef; --muted: #95a3af; --line: #2d3b47; --grid: #1f2a34;
    --agent: #80b1e1; --agent-soft: #1f3347; --run: #aab6c0; --run-soft: #222d37;
    --ok: #5cc28c; --fail: #ef6f5f; --wait: #364a5c; --cache: #5f6d79; --work: #b39ce0; --patch: #e09a55; --focus: #f2c14e;
    color-scheme: dark;
  }
}
:root[data-theme="dark"] {
  --bg: #11171d; --panel: #18212a; --ink: #e4eaef; --muted: #95a3af; --line: #2d3b47; --grid: #1f2a34;
  --agent: #80b1e1; --agent-soft: #1f3347; --run: #aab6c0; --run-soft: #222d37;
  --ok: #5cc28c; --fail: #ef6f5f; --wait: #364a5c; --cache: #5f6d79; --work: #b39ce0; --patch: #e09a55; --focus: #f2c14e;
  color-scheme: dark;
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 var(--sans); }
.wrap { max-width: 1200px; margin: 0 auto; padding: 24px 16px 48px; display: grid; gap: 18px; }
h1 { font-size: 1.5rem; margin: 0; }
h2 { font-size: 1rem; margin: 0; }
.sub { color: var(--muted); margin: 4px 0 0; overflow-wrap: anywhere; }
.stats { display: flex; flex-wrap: wrap; gap: 8px 28px; margin: 0; padding: 0; list-style: none; }
.stats li { display: grid; }
.stats b { font-size: 1.25rem; font-variant-numeric: tabular-nums; }
.stats span { color: var(--muted); font-size: 0.8rem; }
.card { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 14px; display: grid; gap: 10px; min-width: 0; }
.head { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 6px 16px; }
.legend { display: flex; flex-wrap: wrap; gap: 4px 14px; color: var(--muted); font-size: 0.8rem; align-items: center; }
.legend i { display: inline-block; width: 14px; height: 10px; border-radius: 2px; margin-right: 5px; vertical-align: -1px; }
.legend label { display: inline-flex; gap: 5px; align-items: center; cursor: pointer; }
.scroll { overflow-x: auto; }
svg text { font-family: var(--mono); font-size: 12px; fill: var(--ink); }
svg .muted { fill: var(--muted); }
.node { cursor: pointer; }
.node:focus { outline: none; }
.node:focus-visible rect:first-child { stroke: var(--focus); stroke-width: 2.5; }
.node.dim, .edge.dim, .row.dim { opacity: 0.2; }
.edge { fill: none; stroke: var(--line); stroke-width: 1.4; }
.edge.hot { stroke: var(--focus); stroke-width: 2; }
.row { cursor: pointer; }
.row.gone text { text-decoration: line-through; }
.detail { display: grid; gap: 10px; }
.detail .id { font-family: var(--mono); font-size: 1.05rem; font-weight: 600; overflow-wrap: anywhere; }
.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { font-size: 0.78rem; border: 1px solid var(--line); border-radius: 999px; padding: 1px 9px; color: var(--muted); }
.chip.agent { color: var(--agent); border-color: var(--agent); }
.chip.failed { color: var(--fail); border-color: var(--fail); }
.chip.succeeded, .chip.cached { color: var(--ok); border-color: var(--ok); }
pre { font-family: var(--mono); font-size: 0.82rem; background: var(--run-soft); border-radius: 6px; padding: 10px 12px; white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; }
.tries { display: grid; gap: 10px; margin: 0; padding: 0; list-style: none; }
.tries li { display: grid; grid-template-columns: minmax(7rem, max-content) 1fr; gap: 4px 12px; font-size: 0.86rem; }
.tries .t { color: var(--muted); font-variant-numeric: tabular-nums; }
.st-succeeded, .st-cached { color: var(--ok); } .st-failed { color: var(--fail); }
.hint { color: var(--muted); font-size: 0.85rem; margin: 0; }
@media (max-width: 560px) { .tries li { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>${escapeHtml(title)}</h1>
    <p class="sub" id="sub"></p>
  </header>
  <ul class="stats" id="stats"></ul>
  <section class="card">
    <div class="head">
      <h2>Graph</h2>
      <div class="legend">
        <span><i style="background:var(--agent-soft);border:1.4px solid var(--agent)"></i>agent node</span>
        <span><i style="background:var(--run-soft);border:1.4px solid var(--run)"></i>run node</span>
        <span><i style="border:1.4px dashed var(--patch)"></i>added while running</span>
        <label><input type="checkbox" id="showRemoved"> removed nodes</label>
      </div>
    </div>
    <div class="scroll"><svg id="dag" role="img" aria-label="dependency graph"></svg></div>
    <p class="hint">Left to right in dependency order. Nodes in the same column can run at the same time. Select a node to see its attempts.</p>
  </section>
  <section class="card">
    <div class="head">
      <h2>Timeline</h2>
      <div class="legend">
        <span><i style="background:var(--ok)"></i>succeeded</span>
        <span><i style="background:var(--fail)"></i>failed</span>
        <span><i style="background:var(--cache)"></i>cached</span>
        <span><i style="background:var(--wait)"></i>waiting for an agent</span>
        <span><i style="background:var(--work)"></i>running / claimed</span>
        <span><i style="background:var(--patch);width:3px"></i>graph edit</span>
      </div>
    </div>
    <div class="scroll"><svg id="gantt" role="img" aria-label="timeline per node"></svg></div>
  </section>
  <section class="card detail" id="detail" aria-live="polite"><p class="hint">Select a node.</p></section>
</div>
<script id="data" type="application/json">${json}</script>
<script>
(() => {
  const D = JSON.parse(document.getElementById("data").textContent);
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs = {}, parent) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (parent) parent.appendChild(e);
    return e;
  };
  const h = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
  const secs = (s) => s < 90 ? s.toFixed(1) + "s" : Math.floor(s / 60) + "m " + Math.round(s % 60) + "s";
  const cost = D.nodes.flatMap((n) => n.segments).reduce((a, s) => a + (s.costUsd || 0), 0);
  const final = D.nodes.filter((n) => n.status !== "removed");
  const count = (st) => final.filter((n) => n.status === st).length;
  const runs = D.nodes.flatMap((n) => n.segments.filter((s) => s.kind === "run" && n.kind === "agent")).length;

  document.getElementById("sub").textContent =
    (D.source ? D.source + " · " : "") + "planned " + new Date(D.startedAt).toLocaleString() + " · " + D.patches.length + " graph edits";
  const stats = [
    [final.length, "nodes"],
    [count("succeeded") + count("cached"), "done (" + count("cached") + " cached)"],
    [count("failed"), "failed"],
    [runs, "agent runs"],
    ["$" + cost.toFixed(2), D.budget && D.budget.usd ? "agent cost of $" + D.budget.usd : "agent cost"],
    [secs(D.duration), "elapsed"],
  ];
  if (D.budget && D.budget.reachedAt !== undefined) stats.push(["at " + secs(D.budget.reachedAt), "budget reached"]);
  const ul = document.getElementById("stats");
  for (const [v, l] of stats) { const li = h("li"); li.append(h("b", String(v)), h("span", l)); ul.append(li); }

  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const statusColor = (st) => ({ succeeded: "--ok", cached: "--cache", failed: "--fail", running: "--work", claimed: "--work", ready: "--wait", skipped: "--cache", blocked: "--cache" })[st] || "--line";
  let selected = null;

  // ---- graph ----
  const dag = document.getElementById("dag");
  const showRemoved = document.getElementById("showRemoved");
  function drawDag() {
    dag.replaceChildren();
    const shown = D.nodes.filter((n) => showRemoved.checked || n.status !== "removed");
    const byId = new Map(shown.map((n) => [n.id, n]));
    const depth = new Map();
    const d = (id, seen = new Set()) => {
      if (depth.has(id)) return depth.get(id);
      if (seen.has(id)) return 0;
      seen.add(id);
      const n = byId.get(id);
      const v = n ? Math.max(-1, ...n.needs.filter((x) => byId.has(x)).map((x) => d(x, seen))) + 1 : 0;
      depth.set(id, v);
      return v;
    };
    shown.forEach((n) => d(n.id));
    const cols = [];
    for (const n of shown) (cols[depth.get(n.id)] ||= []).push(n);
    const W = 190, H = 46, GX = 56, GY = 14, P = 12;
    const pos = new Map();
    cols.forEach((col, ci) => col.forEach((n, ri) => pos.set(n.id, { x: P + ci * (W + GX), y: P + ri * (H + GY) })));
    const width = P * 2 + cols.length * (W + GX) - GX;
    const height = P * 2 + Math.max(1, ...cols.map((c) => c.length)) * (H + GY) - GY;
    dag.setAttribute("width", width); dag.setAttribute("height", height); dag.setAttribute("viewBox", "0 0 " + width + " " + height);
    const edges = [];
    for (const n of shown) for (const dep of n.needs) {
      const a = pos.get(dep), b = pos.get(n.id);
      if (!a || !b) continue;
      const x1 = a.x + W, y1 = a.y + H / 2, x2 = b.x, y2 = b.y + H / 2, mx = (x1 + x2) / 2;
      edges.push([el("path", { class: "edge", d: "M" + x1 + "," + y1 + " C" + mx + "," + y1 + " " + mx + "," + y2 + " " + x2 + "," + y2 }, dag), dep, n.id]);
    }
    for (const n of shown) {
      const p = pos.get(n.id);
      const g = el("g", { class: "node", tabindex: "0", role: "button", "aria-label": n.id + " " + n.status, "data-id": n.id }, dag);
      const agent = n.kind === "agent";
      el("rect", { x: p.x, y: p.y, width: W, height: H, rx: 7,
        fill: css(agent ? "--agent-soft" : "--run-soft"), stroke: n.origin > 0 ? css("--patch") : css(agent ? "--agent" : "--run"),
        "stroke-width": 1.4, "stroke-dasharray": n.origin > 0 || n.status === "removed" ? "5 3" : "none", opacity: n.status === "removed" ? 0.5 : 1 }, g);
      el("rect", { x: p.x, y: p.y, width: 5, height: H, rx: 2, fill: css(statusColor(n.status)) }, g);
      const label = n.id.length > 22 ? n.id.slice(0, 21) + "…" : n.id;
      el("text", { x: p.x + 12, y: p.y + 19 }, g).textContent = label;
      const tries = n.segments.filter((s) => s.kind === "run" || s.kind === "work").length;
      const meta = n.status + (tries > 1 ? " · " + tries + " tries" : "") + (n.runner ? " · " + n.runner : n.team ? " · " + n.team : "");
      el("text", { x: p.x + 12, y: p.y + 36, class: "muted" }, g).textContent = meta.length > 24 ? meta.slice(0, 23) + "…" : meta;
      g.addEventListener("click", () => select(n.id));
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); select(n.id); } });
    }
    dag._edges = edges;
    highlight();
  }
  showRemoved.addEventListener("change", () => { drawDag(); drawGantt(); });

  // ---- timeline ----
  const gantt = document.getElementById("gantt");
  function drawGantt() {
    gantt.replaceChildren();
    const rows = D.nodes
      .filter((n) => showRemoved.checked || n.status !== "removed")
      .slice()
      .sort((a, b) => ((a.segments[0] || { start: 1e9 }).start - (b.segments[0] || { start: 1e9 }).start) || a.id.localeCompare(b.id));
    const LW = 200, RH = 22, P = 10, AX = 22;
    const span = Math.max(D.duration, 1);
    const plotW = Math.max(420, Math.min(1100, span * 12));
    const width = LW + plotW + P * 2;
    const height = AX + rows.length * RH + P;
    gantt.setAttribute("width", width); gantt.setAttribute("height", height); gantt.setAttribute("viewBox", "0 0 " + width + " " + height);
    const x = (t) => LW + P + (t / span) * plotW;
    const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600].find((s) => span / s <= 10) || 7200;
    for (let t = 0; t <= span + 0.001; t += step) {
      el("line", { x1: x(t), x2: x(t), y1: AX - 4, y2: height - P, stroke: css("--grid") }, gantt);
      el("text", { x: x(t), y: 13, "text-anchor": "middle", class: "muted" }, gantt).textContent = secs(t);
    }
    D.patches.forEach((p, i) => {
      el("line", { x1: x(p.t), x2: x(p.t), y1: AX - 4, y2: height - P, stroke: css("--patch"), "stroke-width": 1.5 }, gantt);
      const tag = el("text", { x: x(p.t) + 3, y: AX + 8, fill: css("--patch") }, gantt);
      tag.textContent = String(i + 1);
      el("title", {}, tag).textContent = "edit " + (i + 1) + ": " + p.ops.join(", ") + (p.added.length ? " · added " + p.added.join(", ") : "") + (p.removed.length ? " · removed " + p.removed.join(", ") : "");
    });
    rows.forEach((n, i) => {
      const y = AX + i * RH;
      const g = el("g", { class: "row" + (n.status === "removed" ? " gone" : ""), "data-id": n.id }, gantt);
      el("rect", { x: 0, y, width, height: RH, fill: "transparent" }, g);
      const label = n.id.length > 26 ? n.id.slice(0, 25) + "…" : n.id;
      el("text", { x: P, y: y + 15 }, g).textContent = label;
      for (const s of n.segments) {
        const end = s.end === undefined ? D.duration : s.end;
        const color = s.kind === "wait" ? "--wait" : s.kind === "cache" || s.kind === "skip" ? "--cache" : s.end === undefined ? "--work" : s.status === "failed" ? "--fail" : s.status === "succeeded" ? "--ok" : "--work";
        const w = Math.max(3, x(end) - x(s.start));
        const r = el("rect", { x: x(s.start), y: y + 5, width: w, height: RH - 10, rx: 2, fill: css(color) }, g);
        el("title", {}, r).textContent = n.id + " · " + (s.kind === "wait" ? "waiting" : s.status || "running") + " · " + secs(s.start) + "–" + secs(end) + (s.by ? " · " + s.by : "") + (s.costUsd ? " · $" + s.costUsd.toFixed(2) : "");
      }
      g.addEventListener("click", () => select(n.id));
    });
    if (D.budget && D.budget.reachedAt !== undefined) {
      el("line", { x1: x(D.budget.reachedAt), x2: x(D.budget.reachedAt), y1: AX - 4, y2: height - P, stroke: css("--fail"), "stroke-dasharray": "4 3" }, gantt);
    }
    highlight();
  }

  // ---- selection ----
  function highlight() {
    const near = new Set();
    if (selected) {
      const n = D.nodes.find((m) => m.id === selected);
      near.add(selected);
      if (n) n.needs.forEach((x) => near.add(x));
      D.nodes.forEach((m) => { if (m.needs.includes(selected)) near.add(m.id); });
    }
    document.querySelectorAll(".node, .row").forEach((e) => e.classList.toggle("dim", !!selected && !near.has(e.dataset.id)));
    for (const [path, a, b] of dag._edges || []) {
      const hot = selected && (a === selected || b === selected);
      path.classList.toggle("hot", !!hot);
      path.classList.toggle("dim", !!selected && !hot);
    }
  }
  function select(id) {
    selected = selected === id ? null : id;
    highlight();
    const box = document.getElementById("detail");
    box.replaceChildren();
    const n = D.nodes.find((m) => m.id === selected);
    if (!n) { box.append(h("p", "Select a node.", "hint")); return; }
    box.append(h("div", n.id, "id"));
    const chips = h("div", undefined, "chips");
    const chip = (t, c) => chips.append(h("span", t, "chip " + (c || "")));
    chip(n.kind, n.kind === "agent" ? "agent" : "");
    chip(n.status, n.status);
    if (n.runner) chip("runner " + n.runner);
    if (n.team) chip("team " + n.team + (n.role ? "/" + n.role : ""));
    if (n.optional) chip("optional");
    if (n.origin > 0) chip("added by edit " + n.origin);
    if (n.removed) chip("removed by edit " + n.removed);
    if (n.needs.length) chip("needs " + n.needs.join(", "));
    if (n.outputs) chip("outputs " + n.outputs.join(", "));
    box.append(chips, h("pre", n.text));
    if (n.result !== undefined) { box.append(h("h2", "Result")); box.append(h("pre", JSON.stringify(n.result, null, 2))); }
    box.append(h("h2", "Attempts"));
    const ol = h("ol", undefined, "tries");
    const shown = n.segments.filter((s) => s.kind !== "wait");
    if (!shown.length) ol.append(h("li", "Not run yet.", "hint"));
    for (const s of shown) {
      const li = h("li");
      const end = s.end === undefined ? "…" : secs(s.end);
      li.append(h("span", secs(s.start) + " – " + end + (s.costUsd ? " · $" + s.costUsd.toFixed(2) : "") + (s.by ? " · " + s.by : ""), "t"));
      const body = h("div");
      body.append(h("div", s.kind === "cache" ? "cached" : s.kind === "skip" ? "skipped" : (s.status || "running"), "st-" + (s.kind === "cache" ? "cached" : s.status || "")));
      if (s.summary) body.append(h("pre", s.summary));
      li.append(body);
      ol.append(li);
    }
    box.append(ol);
  }

  drawDag();
  drawGantt();
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { drawDag(); drawGantt(); });
})();
</script>
</body>
</html>
`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
