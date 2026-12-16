/**
 * MCP Apps 화면의 호스트 연결 (Claude 사이드 패널, ChatGPT·Codex 사이드바, 대화 안 화면).
 * 호스트와 postMessage(JSON-RPC)로 말한다: ui/initialize → 도구 결과 알림을 받아 지도 UI에 데이터만 넘긴다.
 * 처음 한 번 그리고 그 뒤로는 update()로 바뀐 곳만 고친다 (스크롤, 고른 노드가 남는다).
 * 지도 데이터는 언제나 이 화면이 MAP_DATA_TOOL을 직접 불러 받는다 (서버와의 약속은 src/contract.ts).
 * 호스트가 넘겨 주는 mshr_map 결과는 무엇을 볼지만 정한다: ChatGPT·Codex는 그 결과의 _meta를 버리고 넘긴다.
 * 실행 중인 노드가 있으면 3초마다 다시 읽는다.
 */
import type { MapData } from "@mshr/core";
import { Latest } from "@mshr/core/latest";

import { MAP_DATA_TOOL, nextMapQuery, type MapResult, type MapTarget } from "../src/contract.js";
import { type Controls, mount } from "./app.js";

type Json = Record<string, unknown>;
type MapView = { target?: MapTarget; map: MapData | null; live: boolean; message?: string };

interface Host {
  theme?: string;
  displayMode?: string;
  availableDisplayModes?: string[];
}

/** 화면 상태. 호스트와 떼어 시험할 수 있게 따로 둔다. */
export class MapState {
  args: MapTarget = {};
  view: MapView = { map: null, live: false, message: "Waiting for the graph…" };
  projects: string[] = [];
  private lastSuccess?: number;
  /** 마지막 조회만 화면과 타이머를 바꾼다 (패널과 같은 규칙, @mshr/core/latest). */
  readonly reads = new Latest();

  pick(project: string): void {
    this.target({ cwd: project });
  }

  target(args: MapTarget): void {
    if (args.cwd === this.args.cwd && args.graph === this.args.graph) return;
    this.args = args;
    this.reads.supersede();
    // An omitted input is still being resolved. Keep the current map (and its node
    // selection) until the host identifies another project or graph.
    const shown = this.view.target;
    if (shown && (args.cwd === undefined || args.cwd === shown.cwd) && (args.graph === undefined || args.graph === shown.graph)) return;
    this.hostText = this.hostError = undefined;
    this.view = { map: null, live: false, message: "Loading the map…" };
  }

  /** 호스트가 넘긴 mshr_map 결과의 글: 오류면 이유, 아니면 상태 글. 화면이 지도를 못 읽을 때 대신 보인다. */
  hostText?: string;
  /** 그 결과가 오류(그래프 없음 등)였으면 그 이유 */
  hostError?: string;

  /** 결과가 가리키는 프로젝트·그래프를 다음 조회 대상으로 삼는다. */
  aim(result: MapResult): { fellBack: boolean } {
    const data = result.structuredContent ?? {};
    // 이전 서버의 결과에는 다음 조회 인자가 없어 선택 정보로 복원한다.
    const missing = !!data.error && data.picked === false;
    const next = data.nextQuery ?? (data.cwd || missing ? nextMapQuery(data, missing) : undefined);
    if (next) this.target(next);
    const fellBack = !!data.error && next !== undefined && next.cwd === undefined;
    if (Array.isArray(data.projects)) this.projects = data.projects;
    return { fellBack };
  }

  /** 호스트가 넘긴 mshr_map 결과: 볼 대상을 정하고, 지도를 못 읽을 때 대신 보일 글을 둔다. */
  heard(result: MapResult): void {
    const data = result.structuredContent ?? {};
    this.aim(result);
    this.hostError = data.error || undefined;
    this.hostText = data.error || (result.content ?? []).map((c) => c.text ?? "").join("\n") || undefined;
    if (!this.view.map || this.hostError) this.view = { map: null, live: false, message: this.hostError ?? "Loading the map…" };
  }

  /** 지도 데이터를 부르지 못했을 때 보일 글 */
  unreadable(err: unknown): string {
    const why = err instanceof Error ? err.message : typeof (err as { message?: unknown })?.message === "string" ? (err as { message: string }).message : String(err);
    return `Could not read the map data from this app (${why}).${this.hostText ? `\n\n${this.hostText}` : ""}`;
  }

  failed(err: unknown): number {
    if (this.view.map) {
      const at = this.lastSuccess === undefined ? "" : " Last updated " + new Date(this.lastSuccess).toLocaleTimeString() + ".";
      this.view = { ...this.view, live: false, message: "Could not refresh." + at + " Retrying in 10 seconds." };
    } else {
      this.view = { map: null, live: false, message: this.unreadable(err) };
    }
    return 10000;
  }

  /**
   * mshr_map_data 결과를 받아 다음에 볼 대상을 고친다. 다시 부를 간격(ms, 0이면 안 부름)과 그릴 내용을 돌려준다.
   * 도는 노드가 있으면 3초, 시작 전이거나 에이전트를 기다리는 노드가 있으면 10초마다 (msh run 직후에도 멈추지 않게).
   */
  take(result: MapResult): { map: MapData | null; live: boolean; message?: string; again: number } {
    const data = result.structuredContent ?? {};
    if (result.isError) {
      if (data.nextQuery) this.target(data.nextQuery);
      const reason = data.error || result.content?.map((item) => item.text).join("\n") || "tool call failed";
      const again = this.failed(reason);
      return { ...this.view, again };
    }
    const { fellBack } = this.aim(result);
    const map = data.map ?? null;
    const ok = !!map && Array.isArray(map.nodes);
    if (ok) this.lastSuccess = Date.now();
    const message = ok ? undefined : data.error || (result.content ?? []).map((c) => c.text ?? "").join("\n") || "No graph yet.";
    this.view = { map: ok ? map : null, target: ok ? { ...this.args } : undefined, live: !!data.live, message };
    return { ...this.view, again: data.live ? 3000 : fellBack ? 5000 : data.open ? 10000 : 0 };
  }
}

export function connect(el: HTMLElement, version: string): void {
  const state = new MapState();
  let seq = 0;
  let host: Host = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let view: ReturnType<typeof mount> | null = null;
  let shown = "";
  const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void }>();
  const post = (m: Json) => window.parent.postMessage(m, "*");
  // 답이 없는 호스트에 묶여 멈추지 않게 기다릴 시간을 둔다 (서버의 조회 한도 30초보다 길게).
  const rpc = (method: string, params: Json, timeoutMs = 45_000) =>
    new Promise<unknown>((resolve, reject) => {
      const id = ++seq;
      const t = setTimeout(() => pending.delete(id) && reject(new Error(`no answer to ${method}`)), timeoutMs);
      const done = <T>(f: (v: T) => void) => (v: T) => (clearTimeout(t), f(v));
      pending.set(id, { resolve: done(resolve), reject: done(reject) });
      post({ jsonrpc: "2.0", id, method, params });
    });
  const notify = (method: string, params: Json) => post({ jsonrpc: "2.0", method, params });

  const applyTheme = () => {
    if (host.theme === "light" || host.theme === "dark") document.documentElement.dataset.theme = host.theme;
  };
  let height = 0;
  const resize = () => {
    // 대화 안의 iframe이 작업 수만큼 길어지면 고정된 선택 요약도 대화 아래로 밀린다.
    const content = Math.ceil(document.body.getBoundingClientRect().height);
    const h = host.displayMode === "inline" ? Math.min(540, content) : content;
    if (h !== height) notify("ui/notifications/size-changed", { height: (height = h) });
  };
  new ResizeObserver(resize).observe(document.body);

  const controls = (): Controls => {
    const side = (host.availableDisplayModes ?? []).includes("fullscreen") && host.displayMode !== "fullscreen";
    return {
      live: state.view.live,
      projects: state.projects,
      cwd: state.view.target?.cwd ?? state.args.cwd,
      message: state.view.message,
      onPick: (p) => {
        state.pick(p);
        draw();
        refresh();
      },
      onRefresh: refresh,
      onSidePanel: side
        ? () =>
            rpc("ui/request-display-mode", { mode: "fullscreen" })
              .then((r) => {
                host.displayMode = (r as { mode?: string } | null)?.mode ?? host.displayMode;
                draw(true);
                resize();
              })
              .catch(() => {})
        : undefined,
    };
  };

  function draw(force = false) {
    const key = JSON.stringify([state.view, state.projects, state.args]);
    if (key === shown && !force) return;
    shown = key;
    if (view) view.update(state.view.map, controls());
    else view = mount(el, state.view.map, controls());
  }

  function show(result: MapResult) {
    clearTimeout(timer);
    const r = state.take(result ?? {});
    draw();
    applyTheme();
    resize();
    if (r.again) timer = setTimeout(refresh, r.again);
  }

  function refresh() {
    clearTimeout(timer);
    const mine = state.reads.ask();
    rpc("tools/call", { name: MAP_DATA_TOOL, arguments: state.args })
      .then((r) => {
        if (state.reads.current(mine)) show(r as MapResult);
      })
      .catch((err: unknown) => {
        if (!state.reads.current(mine)) return;
        timer = setTimeout(refresh, state.failed(err));
        draw();
        resize();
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
    // 호스트가 넘긴 mshr_map 결과(에이전트가 불렀거나 사이드바에서 열었다)가 볼 대상을 정한다: 그 대상을 새로 읽는다.
    // 그 전에 보낸 조회의 늦은 응답은 refresh가 새 조회를 시작하며 버린다 (reads.ask).
    if (m.method === "ui/notifications/tool-result") {
      state.heard((m.params ?? {}) as MapResult);
      draw();
      return refresh();
    }
    if (m.method === "ui/notifications/tool-input") {
      clearTimeout(timer);
      state.reads.supersede();
      state.target((m.params?.arguments ?? {}) as MapTarget);
      draw();
      return;
    }
    if (m.method === "ui/notifications/host-context-changed") {
      Object.assign(host, m.params);
      applyTheme();
      draw(true);
      resize();
      return;
    }
    if (m.method === "ui/resource-teardown") {
      clearTimeout(timer);
      state.reads.supersede();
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
      resize();
      notify("ui/notifications/initialized", {});
    })
    .catch(() => {});
}
