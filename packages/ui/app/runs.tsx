import type { RunState } from "@mshr/core";
import type { RunItem } from "../src/contract.js";
import { oneLine, projectLabels, runName, type Controls } from "./format.js";
import { Actions } from "./header.js";
import { Icon, Mark } from "./icons.js";
import { locale, say } from "./words.js";

/** 상태 아이콘과 색은 지도의 단계(phase.ts)와 같은 것을 쓴다. */
export const LOOK: Record<RunState, [phase: string, icon: Parameters<typeof Icon>[0]["name"], label: string]> = {
  user: ["user", "ask", "Needs you"],
  working: ["working", "working", "Running"],
  waiting: ["lead", "waiting", "Waiting for an agent"],
  failed: ["failed", "failed", "Failed"],
  done: ["done", "done", "Done"],
  stopped: ["pending", "removed", "Stopped"],
};

const DAY = 24 * 60 * 60 * 1000;
const open = (r: RunItem) => r.state === "user" || r.state === "working" || r.state === "waiting";
/** 끝나지 않았는데 하루 넘게 기록이 없다. 버려둔 실행이 계속 도는 것처럼 보이지 않게 따로 모은다. */
const idle = (r: RunItem, now: number) => open(r) && now - Date.parse(r.updatedAt) > DAY;
/** 지금 바뀌고 있는 실행이 있는지: 있으면 목록을 자주 다시 읽는다. */
export const runsMoving = (runs: readonly RunItem[], now = Date.now()) => runs.some((r) => r.state === "working" && !idle(r, now));

export const GROUPS: [string, (r: RunItem, now: number) => boolean][] = [
  ["Needs you", (r, now) => r.state === "user" && !idle(r, now)],
  ["In progress", (r, now) => (r.state === "working" || r.state === "waiting") && !idle(r, now)],
  ["Finished", (r) => !open(r)],
  ["Left unfinished", idle],
];

/** "Left unfinished"에 모은 실행의 상태 */
export const IDLE = "No activity for a day";

export function ago(at: string, now: number): string {
  const s = Math.max(0, (now - Date.parse(at)) / 1000);
  if (s < 60) return say("just now");
  if (s < 3600) return say("{n}m ago", { n: Math.floor(s / 60) });
  if (s < 86400) return say("{n}h ago", { n: Math.floor(s / 3600) });
  if (s < 7 * 86400) return say("{n}d ago", { n: Math.floor(s / 86400) });
  return new Date(at).toLocaleDateString(locale);
}

export function detailOf(r: RunItem): string {
  if (r.detail) return oneLine(r.detail);
  if (r.past && r.state === "stopped") return say("Replaced by a later plan");
  return r.state === "waiting" && r.done === 0 ? say("Not started") : say(LOOK[r.state][2]);
}

/** 작업 목록: 무엇을 요청했고 어떻게 됐는지. 고르면 그 실행의 지도를 연다. */
export function Runs({ runs, controls, onOpen }: { runs: RunItem[] | null; controls: Controls; onOpen: (run: RunItem) => void }) {
  const now = Date.now();
  const cwds = [...new Set((runs ?? []).map((r) => r.cwd))];
  const labels = new Map(projectLabels(cwds).map((label, i) => [cwds[i]!, label]));
  return (
    <div class="mm">
      <header class="mm-head mm-list-head">
        <div class="mm-title"><Mark /><h1>{say("Runs")}</h1></div>
        <Actions controls={controls} />
        {runs && controls.message && <p class="mm-stale" role="status">{controls.message}</p>}
      </header>
      <div class="mm-main">
        <section class="mm-view" aria-label={say("Runs")}>
          {!runs?.length ? <p class="mm-empty">{runs ? say("No runs yet. Ask your agent to plan work with msh.") : controls.message ?? say("Loading the runs…")}</p>
            : <div class="mm-overview mm-runs">
              {GROUPS.map(([title, belongs]) => {
                const items = runs.filter((r) => belongs(r, now));
                return items.length > 0 && (
                  <section key={title} class="mm-group">
                    <h2>{say(title)} <span class="mm-count">{items.length}</span></h2>
                    {items.map((r) => {
                      const [phase, icon, label] = title === "Left unfinished" ? ["pending", "waiting", IDLE] as const : LOOK[r.state];
                      const project = cwds.length > 1 && runName(r, r.cwd) !== labels.get(r.cwd) && labels.get(r.cwd);
                      return (
                        <button key={r.cwd + r.planId} type="button" class={`mm-row p-${phase}`} onClick={() => onOpen(r)}>
                          <span class={`mm-status p-${phase} s-${icon}`} role="img" aria-label={say(label)} title={say(label)}><Icon name={icon} /></span>
                          <span class="mm-row-text">
                            <strong>{runName(r, r.cwd)}</strong>
                            <span class="mm-run-detail">{detailOf(r)}</span>
                            <span class="mm-row-meta">
                              {project && <span title={r.cwd}>{project}</span>}
                              <span>{r.done} / {r.total}</span>
                              <time dateTime={r.updatedAt} title={new Date(r.updatedAt).toLocaleString(locale)}>{ago(r.updatedAt, now)}</time>
                            </span>
                          </span>
                          <Icon name="next" />
                        </button>
                      );
                    })}
                  </section>
                );
              })}
            </div>}
        </section>
      </div>
    </div>
  );
}
