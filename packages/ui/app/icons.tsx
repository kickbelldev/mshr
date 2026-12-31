import type { MapNode } from "@mshr/core";
import { agentOf, kindLabel, phaseIn, type Task } from "./format.js";
import type { Phase } from "./phase.js";
import { providerOf, type Provider } from "./providers.js";

export const paths = {
  Overview: "M4 5h2m4 0h10M4 12h2m4 0h10M4 19h2m4 0h10",
  Graph: "M3 9h6v6H3zM15 3h6v6h-6zM15 15h6v6h-6zM9 12h3V6h3m-3 6v6h3",
  Timeline: "M3 3v18M7 6h6m-2 6h9M7 18h9",
  refresh: "M20 10a8 8 0 1 0-2 8M20 4v6h-6",
  close: "M6 6l12 12M18 6 6 18",
  next: "m9 6 6 6-6 6",
  back: "m15 6-6 6 6 6",
  expand: "M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7",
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
  agent: "M12 8V4M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2zM9 13v2M15 13v2M1.5 13v3M22.5 13v3",
  approval: "M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM5 20a7 7 0 0 1 14 0",
  ask: "M9 9.5a3 3 0 1 1 4.3 2.7c-.9.4-1.3 1-1.3 1.8M12 17.5v.1",
  star: "m12 4 2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8z",
  run: "M5 7l5 5-5 5M12.5 18H20",
};

export function Icon({ name, size = 16 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

/** 심볼 (assets/brand/small/mark-24px-color.svg). 먹색 바탕까지 심볼이라 밝은 화면과 어두운 화면에 같은 것을 쓴다. */
export function Mark() {
  return (
    <svg class="mm-mark" aria-hidden="true" width="24" height="24" viewBox="0 0 24 24">
      <rect width="24" height="24" rx="5.4" fill="#1D2027" />
      <rect x="0.5" y="0.5" width="23" height="23" rx="4.9" fill="none" stroke="#FFFFFF" stroke-opacity=".17" stroke-width="1" />
      <path d="M5.06 8.02C4.10 5.75 5.73 4.21 10.17 2.64A0.47 0.47 0 0 1 10.76 2.90C11.73 5.17 10.10 6.70 5.66 8.28A0.47 0.47 0 0 1 5.06 8.02Z" fill="#FFE14D" />
      <path d="M5.99 13.59C4.86 10.70 7.55 8.40 14.53 5.56A0.47 0.47 0 0 1 15.15 5.83C16.28 8.72 13.59 11.03 6.61 13.86A0.47 0.47 0 0 1 5.99 13.59Z" fill="#A6E84F" />
      <path d="M8.85 18.17C7.72 15.28 10.41 12.97 17.39 10.14A0.47 0.47 0 0 1 18.01 10.41C19.14 13.30 16.45 15.60 9.47 18.44A0.47 0.47 0 0 1 8.85 18.17Z" fill="#3FD6A0" />
      <path d="M13.24 21.10C12.27 18.83 13.90 17.30 18.34 15.72A0.47 0.47 0 0 1 18.94 15.98C19.90 18.25 18.27 19.79 13.83 21.36A0.47 0.47 0 0 1 13.24 21.10Z" fill="#35C3EC" />
    </svg>
  );
}

function KindMark({ node, provider, size = 14 }: { node: MapNode; provider?: Provider; size?: number }) {
  const label = [kindLabel(node), provider?.label].filter(Boolean).join(" · ");
  return (
    <span class={`mm-node-kind k-${node.kind}`} role="img" aria-label={label} title={label}>
      {provider
        ? <img src={provider.logo} alt="" width={size} height={size} />
        : <Icon name={node.kind} size={size} />}
    </span>
  );
}

/** 작업 종류. 에이전트는 누가 실행하는지 알면 그 아이콘을 쓴다. 이름은 툴팁과 화면 낭독기로 알린다. */
export const Kind = ({ node, size }: { node: MapNode; size?: number }) => <KindMark node={node} size={size} provider={providerOf(agentOf(node))} />;

/** 묶음의 한 열 (작업 종류는 같다). 실행하는 쪽이 정해진 작업들이 모두 같을 때만 그 아이콘을 쓴다. */
export function ColumnKind({ nodes }: { nodes: MapNode[] }) {
  return <KindMark node={nodes[0]!} provider={columnProvider(nodes)} />;
}
export function columnProvider(nodes: MapNode[]): Provider | undefined {
  const names = nodes.map(agentOf).filter((name) => name !== undefined);
  return new Set(names).size === 1 ? providerOf(names[0]) : undefined;
}

interface Status { phase: Phase; look: string; icon: keyof typeof paths }

/** 상태를 말하는 그림. look은 모양(체크, 도는 고리, 빈 동그라미 등)을 고르는 이름이다. */
export function statusIcon(node: Task): Status {
  if (node.asking) return { phase: "user", look: "waiting", icon: "ask" };
  const phase = phaseIn(node);
  const name = phase === "member" || phase === "lead" || phase === "user" ? "waiting"
    : phase === "done" && (node.status === "cached" || node.status === "skipped") ? node.status : phase;
  return { phase, look: name, icon: phase === "user" ? "ask" : name };
}

/**
 * 상태 그림. 끝난 것은 체크만, 아직 차례가 아닌 것은 옅은 동그라미만 그린다. 꽉 찬 동그라미는 사용자가 볼 것(물음과 실패)뿐이다.
 * 데스크톱 앱의 parts.rs(state)와 같은 그림이다.
 */
export function StatusMark({ phase, look, icon, label }: Status & { label?: string }) {
  const loud = phase === "user" || phase === "failed";
  return (
    <svg class={`mm-status p-${phase} s-${look}`} {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": "true" })}
      viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={look === "done" || look === "working" ? 2.4 : 1.8} stroke-linecap="round" stroke-linejoin="round">
      {label && <title>{label}</title>}
      {look === "done" ? <path d={paths.done} />
        : look === "working" ? <><circle cx="12" cy="12" r="8.5" opacity=".22" /><path d="M12 3.5a8.5 8.5 0 0 1 8.5 8.5" /></>
        : look === "pending" ? <circle cx="12" cy="12" r="7.5" />
        : loud ? <><circle cx="12" cy="12" r="9.5" fill="currentColor" stroke="none" /><path class="mm-status-sign" transform="translate(3 3) scale(.75)" stroke-width="3.2" d={paths[icon]} /></>
        : <><circle cx="12" cy="12" r="8.5" /><path transform="translate(3.6 3.6) scale(.7)" stroke-width="2.6" d={paths[icon]} /></>}
    </svg>
  );
}

export const StatusIcon = ({ node }: { node: Task }) => <StatusMark {...statusIcon(node)} />;
