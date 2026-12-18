import type { MapNode } from "@mshr/core";
import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { handler, kindLabel, phaseIn, shortStatus } from "./format.js";
import { StatusIcon } from "./icons.js";
import { layersOf } from "./layout.js";
import { ATTENTION, PHASE_LABEL } from "./phase.js";

// 같은 깊이의 작업을 모아 보여 준다. 실행 순서는 각 작업의 실제 의존 관계를 따른다.
function groupStages(nodes: MapNode[]) {
  const depth = layersOf(nodes);
  const groups: MapNode[][] = [];
  for (const node of nodes) (groups[depth.get(node.id)!] ??= []).push(node);
  return groups.map((items) => {
    const phases = items.map(phaseIn);
    const signals = [...new Set(phases.filter((p) => ATTENTION.includes(p) || p === "working"))];
    return { items, signals, done: phases.filter((p) => p === "done").length };
  });
}

export function Stages({ active, nodes, selected, onPick, onReveal }: {
  active: boolean;
  nodes: MapNode[];
  selected: string | null;
  onPick: (id: string) => void;
  onReveal: (id: string) => void;
}) {
  const list = useRef<HTMLElement>(null);
  const stages = useMemo(() => active ? groupStages(nodes) : [], [active, nodes]);
  const current = active && selected ? nodes.find((n) => n.id === selected) : undefined;
  const stage = current ? stages.findIndex(({ items }) => items.includes(current)) : -1;

  // 처음 보이는 단계에만 실행 상태로 기본값을 정한다. 탭을 떠나도 접어 둔 단계는 기억한다.
  const [view, setView] = useState<{ open: boolean[]; selected: string | null; stage: number }>({
    open: [], selected: null, stage: -1,
  });
  const navigate = selected !== view.selected || stage !== view.stage;
  const open = stages.map(({ signals }, i) =>
    (navigate && i === stage) || (view.open[i] ?? (nodes.length <= 16 || signals.length > 0)));
  useLayoutEffect(() => {
    if (!active) return;
    if (navigate || open.length !== view.open.length) setView({ open, selected, stage });
    if (navigate) list.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active, selected, stage, stages.length]);

  if (!active) return null;
  if (!nodes.length) return <p class="mm-card mm-empty">No visible tasks</p>;
  const toggleAll = (value: boolean) => setView({ ...view, open: open.map(() => value) });
  return (
    <section class="mm-card mm-view mm-stages" aria-label="Stages" ref={list}>
      <div class="mm-stage-tools">
        <strong>{stages.length} dependency stages</strong>
        <button class="mm-link" onClick={() => toggleAll(true)}>Expand all</button>
        <button class="mm-link" onClick={() => toggleAll(false)}>Collapse all</button>
        {current && <button class="mm-btn" onClick={() => onReveal(current.id)}>Show on map</button>}
      </div>
      {stages.map(({ items, signals, done }, i) => (
        <details key={i} class="mm-stage" open={open[i]}>
          <summary onClick={(event) => {
            event.preventDefault();
            setView({ ...view, open: open.map((value, j) => i === j ? !value : value) });
          }}>
            <b>Stage {i + 1}</b>
            <span>{items.map((n) => n.title ?? n.id).join(" · ")}</span>
            {signals.map(phase => <small key={phase} class={`mm-stage-active p-${phase}`}>{PHASE_LABEL[phase]}</small>)}
            <small>{done} / {items.length} done</small>
          </summary>
          <div class="mm-stage-items">
            {items.map((n) => {
              const relation = current?.needs.includes(n.id) ? "Prerequisite" : current && n.needs.includes(current.id) ? "Dependent" : null;
              return (
                <button key={n.id} class={`mm-stage-item k-${n.kind} p-${phaseIn(n)}`} onClick={() => onPick(n.id)} aria-pressed={selected === n.id}>
                  <StatusIcon node={n} />
                  <span>
                    <strong>{n.title ?? n.id}</strong>
                    <small>{[kindLabel(n), handler(n), shortStatus(n)].filter(Boolean).join(" · ")}</small>
                  </span>
                  {relation && <b>{relation}</b>}
                </button>
              );
            })}
          </div>
        </details>
      ))}
    </section>
  );
}
