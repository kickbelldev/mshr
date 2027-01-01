/**
 * MCP Apps 화면의 호스트 연결 (Claude 사이드 패널, ChatGPT·Codex 사이드바, 대화 안 화면).
 * 호스트와 postMessage(JSON-RPC)로 말한다: ui/initialize → 도구 결과 알림을 받아 지도 UI에 데이터만 넘긴다.
 * 처음 한 번 그리고 그 뒤로는 update()로 바뀐 곳만 고친다 (스크롤, 고른 노드가 남는다).
 * 지도 데이터는 언제나 이 화면이 MAP_DATA_TOOL을 직접 불러 받는다 (서버와의 약속은 src/contract.ts).
 * 호스트가 넘겨 주는 mshr_map 결과는 무엇을 볼지만 정한다: ChatGPT·Codex는 그 결과의 _meta를 버리고 넘긴다.
 * 실행 중인 노드가 있으면 3초마다 다시 읽는다.
 *
 * 같은 화면이 채팅 안에도 패널에도 뜬다. 채팅 안에서는 짧은 요약(card.tsx)을, 패널에서는 작업 목록(runs.tsx)과 지도(app.tsx)를 보인다.
 */
import type { MapData } from "@mshr/core";
import { Latest } from "@mshr/core/latest";
import { h, render } from "preact";

import { MAP_DATA_TOOL, MAP_IMAGE_TOOL, MAP_REPLY_TOOL, MAP_RUNS_TOOL, nextMapQuery, type MapContent, type MapImageArgs, type MapReply, type MapReplyArgs, type MapResult, type MapTarget, type RunItem } from "../src/contract.js";
import type { Controls, ReplyResult } from "./format.js";
import { speakLike } from "./languages.js";
import { runsMoving } from "./runs.js";
import { Screen, type ScreenName, type ScreenProps } from "./screen.js";
import { locale, say } from "./words.js";

type Json = Record<string, unknown>;
type MapView = { target?: MapTarget; map: MapData | null; live: boolean; message?: string };

interface Host {
  theme?: string;
  /** 앱의 언어 (BCP 47) */
  locale?: string;
  displayMode?: string;
  availableDisplayModes?: string[];
  containerDimensions?: { height?: number; maxHeight?: number };
}

/**
 * 채팅 안에 떠 있는지. 옆 패널과 전체 화면은 fullscreen으로 온다 (Claude와 ChatGPT의 문서).
 * 높이가 정해진 자리(height)는 채팅처럼 내용만큼 늘어나는 곳이 아니다: 패널도 inline이라고 알리는 앱에서 요약만 보이지 않게 한다.
 */
export const inChat = (host: Host): boolean => host.displayMode === "inline" && host.containerDimensions?.height === undefined;

/** 지도를 그리지 못한 이유. 그래프가 없을 때만 화면의 말로 바꾸고, 다른 오류는 원인을 찾을 수 있게 받은 그대로 보인다. */
const reasonOf = ({ absent, cwd, error }: MapContent): string | undefined =>
  absent && cwd ? say("There is no task graph in {cwd} yet. Ask your agent to plan work with msh.", { cwd }) : error || undefined;

/** 화면 상태. 호스트와 떼어 시험할 수 있게 따로 둔다. */
export class MapState {
  args: MapTarget = {};
  view: MapView = { map: null, live: false };
  screen: "runs" | "map" = "map";
  runs: RunItem[] | null = null;
  runsMessage?: string;
  private lastSuccess?: number;
  /** 마지막 조회만 화면과 타이머를 바꾼다 (@mshr/core/latest). */
  readonly reads = new Latest();

  /** 작업 목록으로. */
  list(): void {
    this.screen = "runs";
    this.reads.supersede();
  }

  /** 목록에서 고른 실행의 지도로. 지난 실행만 계획을 붙든다: 지금 실행은 계획이 바뀌면 따라간다. */
  open(run: RunItem): void {
    this.screen = "map";
    this.reads.supersede();
    this.target({ cwd: run.cwd, graph: run.graph, ...(run.past ? { plan: run.planId } : {}) });
  }

  /** 작업 목록 조회의 결과. 다시 부를 간격(ms)을 돌려준다. */
  takeRuns(result: MapResult): number {
    const runs = result.structuredContent?.runs;
    if (result.isError || !Array.isArray(runs)) return this.runsFailed();
    this.runs = runs;
    this.runsMessage = undefined;
    return runsMoving(runs) ? 3000 : runs.length ? 10000 : 5000;
  }

  runsFailed(): number {
    this.runsMessage = say("Could not read the runs. Retrying in 10 seconds.");
    return 10000;
  }

  target(args: MapTarget): void {
    if (args.cwd === this.args.cwd && args.graph === this.args.graph && args.plan === this.args.plan) return;
    this.args = args;
    this.reads.supersede();
    // An omitted input is still being resolved. Keep the current map (and its node
    // selection) until the host identifies another project or graph.
    const shown = this.view.target;
    if (shown && (args.cwd === undefined || args.cwd === shown.cwd) && (args.graph === undefined || args.graph === shown.graph) && args.plan === shown.plan) return;
    this.hostText = this.hostError = undefined;
    this.view = { map: null, live: false, message: say("Loading the map…") };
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
    return { fellBack };
  }

  /** 호스트가 넘긴 mshr_map 결과: 볼 대상을 정하고, 지도를 못 읽을 때 대신 보일 글을 둔다. */
  heard(result: MapResult): void {
    const data = result.structuredContent ?? {};
    this.aim(result);
    this.hostError = reasonOf(data);
    this.hostText = this.hostError || (result.content ?? []).map((c) => c.text ?? "").join("\n") || undefined;
    if (!this.view.map || this.hostError) this.view = { map: null, live: false, message: this.hostError ?? say("Loading the map…") };
  }

  /** 지도 데이터를 부르지 못했을 때 보일 글 */
  unreadable(err: unknown): string {
    const why = err instanceof Error ? err.message : typeof (err as { message?: unknown })?.message === "string" ? (err as { message: string }).message : String(err);
    return `${say("Could not read the map data from this app ({why}).", { why })}${this.hostText ? `\n\n${this.hostText}` : ""}`;
  }

  failed(err: unknown): number {
    if (this.view.map) {
      const at = this.lastSuccess !== undefined && say("Last updated {time}.", { time: new Date(this.lastSuccess).toLocaleTimeString(locale) });
      this.view = { ...this.view, live: false, message: [say("Could not refresh."), at, say("Retrying in 10 seconds.")].filter(Boolean).join(" ") };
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
    const message = ok ? undefined : reasonOf(data) || (result.content ?? []).map((c) => c.text ?? "").join("\n") || say("No graph yet.");
    this.view = { map: ok ? map : null, target: ok ? { ...this.args } : undefined, live: !!data.live, message };
    return { ...this.view, again: data.live ? 3000 : fellBack ? 5000 : data.open ? 10000 : 0 };
  }
}

/** 화면이 서버를 부르는 길. MCP 앱은 호스트를 거치고(connect), msh map --serve는 직접 부른다(serve). */
export interface Link {
  call(name: string, args: object): Promise<unknown>;
  /** 리드와 이어진 대화에 사용자의 답을 알린다. 알렸으면 true. */
  tellLead?(text: string): Promise<boolean>;
  controls?(): Controls;
  /** 채팅 안의 요약을 보일 자리인지. */
  chat?(): boolean;
  /** 요약에서 지도를 열었다. task: 고른 작업. */
  openMap?(task?: string): void;
  /** 목록에서 실행을 골랐다. */
  opened?(): void;
  /** 작업 목록을 읽을 수 있는지. */
  runs?: boolean;
  /** 다시 그린 뒤 */
  drawn?(): void;
  /** 끝난 그래프도 다시 읽을 간격. 없으면 멈춘다. */
  rest?: number;
}

/** 리드의 대화에 사용자의 말로 남길 글. */
export function replyText(reply: MapReply, question: string): string {
  const did = reply.kind === "answer" ? say("On the mshr map I answered \"{question}\"", { question })
    : reply.choice !== undefined ? say("On the mshr map I picked \"{choice}\" and approved \"{question}\"", { question, choice: reply.choice })
    : reply.kind === "approve" ? say("On the mshr map I approved \"{question}\"", { question }) : say("On the mshr map I rejected \"{question}\"", { question });
  return `${did}${reply.text.trim() ? `: ${reply.text.trim()}` : "."}\n\n${say("mshr already recorded this. If you lead this graph, continue with msh wait.")}`;
}

/** 화면을 그리는 쪽. 바뀔 때마다 그릴 것 전부를 받는다. */
type Show = (screen: ScreenProps) => void;

// 말이 바뀌면 처음부터 다시 그린다: 미리 만들어 둔 글이 옛말로 남지 않게.
const onPage = (el: HTMLElement): Show => (screen) => render(h(Screen, { key: locale ?? "en", ...screen }), el);

/** 지도를 읽고 그리고 답을 보내는 한 벌. 서버를 부르는 길과 그리는 쪽만 다르다 (데스크톱 앱은 packages/desktop/bridge). */
export function follow(show: Show, state: MapState, link: Link) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let shown = "";

  /** 답은 그릴 때 보이던 프로젝트·그래프·계획에만 보낸다. */
  const replyTo = ({ target, map }: MapView): Controls["onReply"] => {
    if (!target?.cwd || !map?.planId || map.past) return undefined;
    const at = { cwd: target.cwd, graph: map.graph ?? "", plan: map.planId };
    return async (reply): Promise<ReplyResult> => {
      const question = reply.kind === "answer" ? map.messages?.find((m) => m.id === reply.message)?.text : map.nodes.find((n) => n.id === reply.node)?.text;
      const result = await link.call(MAP_REPLY_TOOL, { ...at, reply } satisfies MapReplyArgs).then((r) => (r as MapResult).structuredContent?.reply, () => undefined);
      if (result === "changed") {
        refresh();
        return { ok: false, closed: true, note: say("Nothing was sent: this was already answered, or it changed while you were writing.") };
      }
      if (result !== "recorded") return { ok: false, note: say("Could not send this. Try again.") };
      refresh();
      const told = await link.tellLead?.(replyText(reply, question ?? "")).catch(() => false);
      return { ok: true, note: told ? say("Sent.") : say("Recorded. If the lead agent has stopped, tell it to continue.") };
    };
  };

  const imageFrom = ({ target, map }: MapView): Controls["onImage"] => {
    const cwd = target?.cwd;
    if (!cwd || !map) return undefined;
    return async (src) => ((await link.call(MAP_IMAGE_TOOL, { cwd, graph: map.graph ?? "", ...(target.plan ? { plan: target.plan } : {}), src } satisfies MapImageArgs)) as MapResult).structuredContent?.image;
  };

  const screen = (): ScreenName => (link.chat?.() ? "chat" : state.screen);
  const go = (move: () => void) => {
    move();
    draw(true);
    refresh();
  };

  function draw(force = false) {
    const name = screen();
    // 목록의 "3m ago"는 데이터가 그대로여도 시간이 지나면 바뀐다.
    const key = JSON.stringify(name === "runs" ? [name, state.runs, state.runsMessage, Math.floor(Date.now() / 60_000)] : [name, state.view, state.args]);
    if (key === shown && !force) return;
    shown = key;
    const controls: Controls = name === "runs"
      ? { message: state.runsMessage, onRefresh: refresh, ...link.controls?.() }
      : {
          live: state.view.live,
          cwd: state.view.target?.cwd ?? state.args.cwd,
          message: state.view.message ?? (state.view.map ? undefined : say("Waiting for the graph…")),
          onRefresh: refresh,
          onRuns: link.runs ? () => go(() => state.list()) : undefined,
          onReply: replyTo(state.view),
          onImage: imageFrom(state.view),
          ...link.controls?.(),
        };
    show({
      name, controls, data: state.view.map, runs: state.runs,
      onOpenRun: (run) => go(() => {
        link.opened?.();
        state.open(run);
      }),
      onOpenMap: (task) => link.openMap?.(task),
    });
    link.drawn?.();
  }

  function refresh() {
    clearTimeout(timer);
    const mine = state.reads.ask();
    const list = screen() === "runs";
    const read = list
      ? link.call(MAP_RUNS_TOOL, {}).then((r) => () => state.takeRuns((r as MapResult | null) ?? {}))
      : link.call(MAP_DATA_TOOL, state.args).then((r) => () => state.take((r as MapResult | null) ?? {}).again || link.rest);
    read
      .catch((err: unknown) => () => (list ? state.runsFailed() : state.failed(err)))
      .then((take) => {
        if (!state.reads.current(mine)) return;
        const again = take();
        draw();
        if (again) timer = setTimeout(refresh, again);
      });
  }

  /** 진행 중인 조회를 버리고 멈춘다. */
  const stop = () => {
    clearTimeout(timer);
    state.reads.supersede();
  };
  return { draw, refresh, stop };
}

/** msh map --serve가 내준 화면. 주소의 # 뒤가 열쇠다. */
export function serve(el: HTMLElement): void {
  speakLike(navigator.languages);
  const key = location.hash.slice(1);
  const state = new MapState();
  const { draw, refresh } = follow(onPage(el), state, {
    rest: 10_000,
    async call(name, args) {
      const res = await fetch("/call", {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
        body: JSON.stringify({ name, arguments: args }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
  });
  draw();
  refresh();
}

/** 앱의 언어를 따른다. 앱이 알려 주지 않으면 브라우저의 언어를 쓴다 (ChatGPT는 window.openai에도 적어 둔다). */
function speakLikeHost(host: Host): void {
  const told = host.locale ?? (window as { openai?: { locale?: string } }).openai?.locale;
  speakLike(told ? [told] : navigator.languages);
}

export function connect(el: HTMLElement, version: string): void {
  const state = new MapState();
  let seq = 0;
  let host: Host = {};
  speakLikeHost(host);
  // 앱이 자리를 알려 주기 전에는 작은 쪽(요약)으로 그린다: 채팅 안에서 큰 화면이 잠깐 떴다 줄어들지 않게.
  let placed = false;
  // 채팅 안에서 지도를 펼쳤다 (패널로 옮길 수 없는 앱).
  let spread = false;
  let start: string | undefined;
  // 이 대화가 띄운 실행. 목록에서 다른 실행을 보고 있을 수 있어 따로 기억한다.
  let asked: MapTarget | undefined;
  let canTell = false;
  let canOpen = false;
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

  const { draw, refresh, stop } = follow(onPage(el), state, {
    call: (name, args) => rpc("tools/call", { name, arguments: args }),
    async tellLead(text) {
      // 목록에서 고른 다른 실행은 이 대화의 리드가 맡은 것이 아닐 수 있다.
      if (!canTell || state.args.cwd !== asked?.cwd || (state.args.graph ?? "") !== (asked?.graph ?? "")) return false;
      const r = (await rpc("ui/message", { role: "user", content: [{ type: "text", text }] })) as { isError?: boolean } | null;
      return !r?.isError;
    },
    drawn() {
      applyTheme();
      resize();
    },
    runs: true,
    opened: () => (start = undefined),
    chat: () => !placed || (inChat(host) && !spread),
    openMap(task) {
      start = task;
      const unfold = () => {
        spread = true;
        draw(true);
      };
      if (!canPanel()) return unfold();
      toPanel().then((moved) => moved || unfold(), unfold);
    },
    controls: () => ({
      start,
      onLink: canOpen ? (url) => void rpc("ui/open-link", { url }).catch(() => {}) : undefined,
      onSidePanel: canPanel() ? () => void toPanel().catch(() => {}) : undefined,
      onLess: spread ? () => {
        fold();
        draw(true);
      } : undefined,
    }),
  });

  const canPanel = () => (host.availableDisplayModes ?? []).includes("fullscreen") && host.displayMode !== "fullscreen";
  /** 패널로 옮겼으면 true. */
  const toPanel = async () => {
    const mode = ((await rpc("ui/request-display-mode", { mode: "fullscreen" })) as { mode?: string } | null)?.mode;
    place(mode ? { displayMode: mode } : {});
    draw(true);
    return host.displayMode === "fullscreen";
  };
  /** 다시 요약으로. 요약은 패널에서 무엇을 보았든 이 대화가 띄운 실행을 보인다. */
  const fold = () => {
    spread = false;
    if (!asked || (state.screen === "map" && state.args.cwd === asked.cwd && state.args.graph === asked.graph && !state.args.plan)) return;
    state.screen = "map";
    state.target(asked);
    refresh();
  };
  const place = (next: Host) => {
    const moved = next.displayMode !== undefined && next.displayMode !== host.displayMode;
    host = { ...host, ...next };
    speakLikeHost(host);
    if (moved) spread = false;
    if (moved && inChat(host)) fold();
  };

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
      const result = (m.params ?? {}) as MapResult;
      // 사이드바나 패널 메뉴에서 바로 열었다: 볼 실행을 정해 준 쪽이 없으므로 목록부터 보인다.
      const home = !asked && !inChat(host) && result.structuredContent?.picked === false && state.args.graph === undefined;
      start = undefined;
      state.screen = home ? "runs" : "map";
      state.heard(result);
      asked = { ...state.args };
      draw();
      return refresh();
    }
    if (m.method === "ui/notifications/tool-input") {
      stop();
      state.target((m.params?.arguments ?? {}) as MapTarget);
      draw();
      return;
    }
    if (m.method === "ui/notifications/host-context-changed") {
      place((m.params ?? {}) as Host);
      draw(true);
      return;
    }
    if (m.method === "ui/resource-teardown") {
      stop();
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
      const { hostContext, hostCapabilities } = (r ?? {}) as { hostContext?: Host; hostCapabilities?: { message?: object; openLinks?: object } };
      host = hostContext ?? {};
      speakLikeHost(host);
      placed = true;
      canTell = !!hostCapabilities?.message;
      canOpen = !!hostCapabilities?.openLinks;
      draw(true);
      notify("ui/notifications/initialized", {});
    })
    .catch(() => {
      placed = true;
      draw(true);
    });
}
