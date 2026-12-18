import type { MapData, MapNode } from "@mshr/core";
import { useLayoutEffect, useRef } from "preact/hooks";
import { description, focusTask, kindLabel, phaseIn, secs, type Paths } from "./format.js";
import { Icon, StatusIcon } from "./icons.js";
import type { Phase } from "./phase.js";

const groups: [Phase, string][] = [
  ["failed", "Failed"], ["working", "Running"], ["lead", "Waiting for lead"],
  ["member", "Waiting for members"], ["queued", "Queued"], ["blocked", "Blocked"],
  ["pending", "Pending"], ["done", "Completed"], ["removed", "Removed"],
];

export function Overview({ data, nodes, paths, selected, onPick }: {
  data: MapData; nodes: MapNode[]; paths: Paths; selected: string | null; onPick: (id: string) => void;
}) {
  // 실시간 갱신으로 행이 다른 그룹에 다시 생겨도 키보드 탐색 위치를 잃지 않는다.
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const previous = focused.current;
    if (!previous || previous.isConnected) return;
    focused.current = null;
    if (document.activeElement !== document.body) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(previous.dataset.task!)}"]`);
    focusTask(row ?? list.current?.querySelector<HTMLElement>("summary, button"));
  }, [nodes]);
  return (
    <div class="mm-overview" ref={list}>
      {groups.map(([phase, label]) => {
        const items = nodes.filter((n) => phaseIn(n) === phase);
        if (!items.length) return null;
        const rows = items.map((n) => {
          const last = n.segments.at(-1);
          return (
            <button key={n.id} data-task={n.id} onFocus={(event) => { focused.current = event.currentTarget; }} class={`mm-row k-${n.kind} p-${phase}`} aria-pressed={selected === n.id} onClick={() => onPick(n.id)}>
              <StatusIcon node={n} />
              <span class="mm-row-text">
                <strong>{n.title ?? n.id}</strong>
                <span class="mm-row-meta">
                  <span class="mm-node-kind">{kindLabel(n)}</span>
                  <span class="mm-muted">{description(n, paths)}</span>
                </span>
              </span>
              {last && <span class="mm-time">{secs((last.end ?? data.duration) - last.start)}</span>}
              <Icon name="next" />
            </button>
          );
        });
        const title = <>{label} <span class="mm-count">{items.length}</span></>;
        return phase === "done" && items.length < nodes.length
          ? <details key={phase} class="mm-group"><summary>{title}</summary>{rows}</details>
          : <section key={phase} class="mm-group"><h2>{title}</h2>{rows}</section>;
      })}
    </div>
  );
}
