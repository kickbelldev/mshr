/**
 * MCP Apps 화면의 호스트 연결 (Claude 사이드 패널, ChatGPT·Codex 사이드바, 대화 안 화면).
 * 호스트와 postMessage(JSON-RPC)로 말한다: ui/initialize → 도구 결과 알림을 받아 지도 UI에 데이터만 넘긴다.
 * 처음 한 번 그리고 그 뒤로는 update()로 바뀐 곳만 고친다 (스크롤, 고른 노드가 남는다).
 * 실행 중인 노드가 있으면 3초마다 mshr_map을 다시 부른다.
 */
import type { MapData } from "@mshr/core";

import { type Controls, mount } from "./app.js";

type Json = Record<string, unknown>;
/** mshr_map 결과 (packages/cli/src/mcp.ts) */
export interface MapResult {
  content?: { type: string; text?: string }[];
  structuredContent?: { cwd?: string; picked?: boolean; graph?: string | null; live?: boolean; open?: boolean; error?: string; projects?: string[] };
  _meta?: { "mshr/map"?: MapData | null };
}
interface Host {
  theme?: string;
  displayMode?: string;
  availableDisplayModes?: string[];
}

/** 화면 상태. 호스트와 떼어 시험할 수 있게 따로 둔다. */
export class MapState {
  args: { cwd?: string; graph?: string } = {};
  projects: string[] = [];
  /**
   * 화면을 바꿀 수 있는 마지막 일의 번호. 조회를 보낼 때, 프로젝트를 고를 때, 호스트가 결과를 직접 보낼 때 오른다.
   * 응답은 자기 번호가 아직 마지막일 때만 화면과 타이머를 고친다: 같은 그래프를 다시 읽어도 먼저 보낸 조회의
   * 늦은 응답(예: 지난 실행의 succeeded)이 새 응답(running)을 덮지 못한다.
   */
  private latest = 0;

  /** 새 조회의 번호. 그 전에 보낸 조회는 모두 낡는다. */
  ask(): number {
    return ++this.latest;
  }

  /** 조회 없이 화면이 바뀌었다 (호스트 결과, 프로젝트·인자 변경): 보낸 조회는 모두 낡는다. */
  supersede(): void {
    this.latest++;
  }

  current(ticket: number): boolean {
    return ticket === this.latest;
  }

  pick(project: string): void {
    this.args = { cwd: project };
    this.supersede();
  }

  /**
   * 결과를 받아 다음에 볼 대상을 고친다. 다시 부를 간격(ms, 0이면 안 부름)과 그릴 내용을 돌려준다.
   * 도는 노드가 있으면 3초, 시작 전이거나 에이전트를 기다리는 노드가 있으면 10초마다 (msh run 직후에도 멈추지 않게).
   */
  take(result: MapResult): { map: MapData | null; live: boolean; message?: string; again: number } {
    const data = result.structuredContent ?? {};
    const map = result._meta?.["mshr/map"] ?? null;
    // 최근 프로젝트를 못 찾아 기본 폴더를 본 결과에는 묶이지 않는다: 다음 새로 고침도 인자 없이 최근 프로젝트를 찾는다.
    const fellBack = !!data.error && data.picked === false;
    // 보고 있는 그래프를 다음 조회에도 그대로 보낸다. 기본 그래프는 ""로: 서버가 최근 그래프로 바꾸지 않게.
    if (data.cwd && !fellBack) this.args = { cwd: data.cwd, graph: data.graph ?? "" };
    if (Array.isArray(data.projects)) this.projects = data.projects;
    const ok = !!map && Array.isArray(map.nodes);
    const message = ok ? undefined : data.error || (result.content ?? []).map((c) => c.text ?? "").join("\n") || "No graph yet.";
    return { map: ok ? map : null, live: !!data.live, message, again: data.live ? 3000 : fellBack ? 5000 : data.open ? 10000 : 0 };
  }
}

export function connect(el: HTMLElement, version: string): void {
  const state = new MapState();
  let seq = 0;
  let host: Host = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let view: ReturnType<typeof mount> | null = null;
  let shown = "";
  let last: { map: MapData | null; live: boolean; message?: string } = { map: null, live: false, message: "Waiting for the graph…" };
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  const post = (m: Json) => window.parent.postMessage(m, "*");
  const rpc = (method: string, params: Json) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      post({ jsonrpc: "2.0", id, method, params });
    });
  const notify = (method: string, params: Json) => post({ jsonrpc: "2.0", method, params });

  const applyTheme = () => {
    if (host.theme === "light" || host.theme === "dark") document.documentElement.dataset.theme = host.theme;
  };
  let height = 0;
  const resize = () => {
    const h = Math.ceil(document.documentElement.scrollHeight);
    if (h !== height) notify("ui/notifications/size-changed", { height: (height = h) });
  };
  new ResizeObserver(resize).observe(document.body);

  const controls = (): Controls => {
    const side = (host.availableDisplayModes ?? []).includes("fullscreen") && host.displayMode !== "fullscreen";
    return {
      live: last.live,
      projects: state.projects,
      cwd: state.args.cwd,
      message: last.message,
      onPick: (p) => {
        state.pick(p);
        refresh();
      },
      onRefresh: refresh,
      onSidePanel: side
        ? () =>
            rpc("ui/request-display-mode", { mode: "fullscreen" })
              .then((r) => {
                host.displayMode = (r as { mode?: string } | null)?.mode ?? host.displayMode;
                draw(true);
              })
              .catch(() => {})
        : undefined,
    };
  };

  function draw(force = false) {
    const key = JSON.stringify([last, state.projects, state.args]);
    if (key === shown && !force) return;
    shown = key;
    if (view) view.update(last.map, controls());
    else view = mount(el, last.map, controls());
  }

  function show(result: MapResult) {
    clearTimeout(timer);
    const r = state.take(result ?? {});
    last = { map: r.map, live: r.live, message: r.message };
    draw();
    applyTheme();
    resize();
    if (r.again) timer = setTimeout(refresh, r.again);
  }

  function refresh() {
    clearTimeout(timer);
    const mine = state.ask();
    rpc("tools/call", { name: "mshr_map", arguments: state.args })
      .then((r) => {
        if (state.current(mine)) show(r as MapResult);
      })
      .catch(() => {
        if (state.current(mine)) timer = setTimeout(refresh, 10000);
      });
  }

  window.addEventListener("message", (ev: MessageEvent) => {
    const m = ev.data as Json & { id?: number; method?: string; params?: Json; result?: unknown; error?: unknown };
    if (!m || m.jsonrpc !== "2.0") return;
    if (m.method === undefined) {
      const p = pending.get(m.id!);
      if (!p) return;
      pending.delete(m.id!);
      return m.error ? p.reject(m.error) : p.resolve(m.result);
    }
    // 호스트가 직접 보낸 결과(에이전트가 mshr_map을 불렀다)가 가장 새롭다: 그 전에 보낸 조회의 늦은 응답은 버린다.
    if (m.method === "ui/notifications/tool-result") {
      state.supersede();
      return show(m.params as MapResult);
    }
    if (m.method === "ui/notifications/tool-input") {
      const a = m.params?.arguments as { cwd?: string; graph?: string } | undefined;
      if (a?.cwd) {
        state.args = a;
        state.supersede();
      }
      return;
    }
    if (m.method === "ui/notifications/host-context-changed") {
      Object.assign(host, m.params);
      applyTheme();
      return;
    }
    if (m.id !== undefined) post({ jsonrpc: "2.0", id: m.id, result: {} }); // ping, ui/resource-teardown 등
  });

  draw();
  rpc("ui/initialize", {
    appInfo: { name: "mshr", version },
    appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
    protocolVersion: "2026-01-26",
  })
    .then((r) => {
      host = ((r as { hostContext?: Host } | null)?.hostContext ?? {}) as Host;
      applyTheme();
      draw(true);
      notify("ui/notifications/initialized", {});
    })
    .catch(() => {});
}
