import type { MapData, MapNode } from "@mshr/core";
import { useLayoutEffect, useRef } from "preact/hooks";
import { description, focusTask, phaseIn, secs, summaryLine, type Paths } from "./format.js";
import { Icon, Kind, StatusIcon } from "./icons.js";
import type { Phase } from "./phase.js";
import { say } from "./words.js";

/** 화면에 적을 때 say로 옮긴다. */
export const groups: [Phase, string][] = [
  ["failed", "Failed"], ["working", "Running"], ["user", "Waiting for your approval"], ["lead", "Waiting for lead"],
  ["member", "Waiting for members"], ["queued", "Queued"], ["blocked", "Blocked"],
  ["pending", "Pending"], ["done", "Completed"], ["removed", "Removed"],
];

export function Overview({ data, nodes, paths, selected, lit, onPick }: {
  data: MapData; nodes: MapNode[]; paths: Paths; selected: string | null; lit: Set<string> | null; onPick: (id: string) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef<HTMLButtonElement | null>(null);
  // 갱신으로 행이 그룹을 옮겼을 때는 사람이 접어 둔 상태를 유지한다.
  useLayoutEffect(() => {
    const previous = focused.current;
    if (!previous || previous.isConnected) return;
    focused.current = null;
    if (document.activeElement !== document.body) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(previous.dataset.task!)}"]`);
    focusTask(row ?? list.current?.querySelector<HTMLElement>("summary, button"));
  }, [nodes]);

  // 상세에서 다른 작업으로 이동한 경우에만 펼친다. 포커스는 상세 제목에 남긴다.
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row) return;
    const group = row.closest("details");
    if (group) group.open = true;
    row.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  const byPhase = new Map<Phase, MapNode[]>();
  for (const node of nodes) {
    const phase = phaseIn(node);
    const items = byPhase.get(phase);
    if (items) items.push(node);
    else byPhase.set(phase, [node]);
  }
  return (
    <div class="mm-overview" ref={list}>
      {groups.map(([phase, label]) => {
        const items = byPhase.get(phase);
        if (!items) return null;
        const collapsible = phase === "done" && items.length < nodes.length;
        const Group = collapsible ? "details" : "section";
        const Heading = collapsible ? "summary" : "h2";
        return (
          <Group key={phase} class={`mm-group p-${phase}`}>
            <Heading>{say(label)} <span class="mm-count">{items.length}</span></Heading>
            {items.map((n) => {
              const last = n.segments.at(-1);
              return (
                <button key={n.id} data-task={n.id} type="button" class={`mm-row k-${n.kind} p-${phase}${lit && !lit.has(n.id) ? " dim" : ""}`}
                  aria-pressed={selected === n.id} onClick={() => onPick(n.id)}
                  onFocus={(event) => { focused.current = event.currentTarget; }}>
                  <StatusIcon node={n} />
                  <span class="mm-row-text">
                    <strong>{n.title ?? n.id}</strong>
                    <span class="mm-row-meta">
                      <Kind node={n} />
                      <span>{description(n, paths)}</span>
                    </span>
                    {phase === "done" && n.summary && <span class="mm-row-summary">{summaryLine(n)}</span>}
                  </span>
                  <span class="mm-time">{last && secs((last.end ?? data.duration) - last.start)}</span>
                  <Icon name="next" />
                </button>
              );
            })}
          </Group>
        );
      })}
    </div>
  );
}
