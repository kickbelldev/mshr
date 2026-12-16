import type { MapNode } from "@mshr/core";
import { phaseIn } from "./format.js";

const paths = {
  Overview: "M4 5h2m4 0h10M4 12h2m4 0h10M4 19h2m4 0h10",
  Graph: "M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3",
  Timeline: "M3 3v18M7 6h6m-2 6h9M7 18h9",
  refresh: "M20 10a8 8 0 1 0-2 8M20 4v6h-6",
  close: "M6 6l12 12M18 6 6 18",
  next: "m9 6 6 6-6 6",
  done: "m5 12 4 4L19 6",
  failed: "M12 6v7m0 4v.2",
  working: "M12 3a9 9 0 1 1-9 9",
  blocked: "M7 7l10 10",
  waiting: "M12 6v6l4 2",
  queued: "m9 7 6 5-6 5z",
  skipped: "m6 7 7 5-7 5zM17 7v10",
  cached: "M6 9h12v8H6zM5 6h14",
  pending: "M8 12h.1m3.9 0h.1m3.9 0h.1",
  removed: "M6 12h12",
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

export function StatusIcon({ node }: { node: MapNode }) {
  const phase = phaseIn(node);
  const name = phase === "member" || phase === "lead" ? "waiting"
    : phase === "done" && (node.status === "cached" || node.status === "skipped") ? node.status : phase;
  return <span class={`mm-status p-${phase} s-${name}`}><Icon name={name} /></span>;
}
