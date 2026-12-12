import type { MapData, MapNode } from "@mshr/core";
import { phaseIn, secs, segTone, statusLabel, who } from "./format.js";

export function Detail({ node: n, data, onClose }: { node: MapNode; data: MapData; onClose: () => void }) {
  const shown = n.segments.filter((s) => s.kind !== "wait");
  const command = n.runner ? data.runners?.[n.runner] : undefined;
  return (
    <aside class="mm-card mm-detail" aria-live="polite">
      <div class="mm-card-head">
        <div>
          <h2>{n.title ?? n.id}</h2>
          {n.title && <p class="mm-mono mm-muted">{n.id}</p>}
        </div>
        <button class="mm-btn mm-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <div class="mm-chips">
        <span class={`mm-chip p-${phaseIn(n)}`}>{statusLabel(n)}</span>
        <span class="mm-chip">{n.kind === "agent" ? "agent" : "run"}</span>
        {who(n) && <span class="mm-chip" title={command}>{who(n)}</span>}
        {n.optional && <span class="mm-chip">optional</span>}
        {n.origin > 0 && <span class="mm-chip">added by edit {n.origin}</span>}
        {n.removed && <span class="mm-chip">removed by edit {n.removed}</span>}
      </div>
      {n.needs.length > 0 && <p class="mm-muted mm-small">needs {n.needs.join(", ")}</p>}
      {n.outputs && <p class="mm-muted mm-small">outputs {n.outputs.join(", ")}</p>}
      <pre>{n.text}</pre>
      {n.result !== undefined && (
        <>
          <h3>Result</h3>
          <pre>{JSON.stringify(n.result, null, 2)}</pre>
        </>
      )}
      <h3>Attempts</h3>
      {shown.length === 0 ? (
        <p class="mm-muted mm-small">Not run yet.</p>
      ) : (
        <ol class="mm-tries">
          {shown.map((s) => (
            <li>
              <span class="mm-muted">
                {secs(s.start)} – {s.end === undefined ? "…" : secs(s.end)}
                {s.costUsd ? ` · $${s.costUsd.toFixed(2)}` : ""}
                {s.by ? ` · ${s.by}` : ""}
              </span>
              <span class={`mm-st k-${segTone(s)}`}>{s.status}</span>
              {s.summary && <pre>{s.summary}</pre>}
            </li>
          ))}
        </ol>
      )}
    </aside>
  );
}
