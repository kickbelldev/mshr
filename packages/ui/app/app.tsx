import type { MapData } from "@mshr/core";
import { blockingPaths } from "@mshr/core/phase";
import { render } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { Crew, hasCrew, Messages } from "./crew.js";
import { Detail } from "./detail.js";
import { focusTask, forUser, phaseClass, phaseIn, selectionIn, spotted, targetOf, useWidth, withTaskLabels, type Controls, type Reveal, type Selection, type Spot, useCompact, withQuestions } from "./format.js";
import { Graph, type Zoom } from "./graph.js";
import { Attention, Empty, Header, Keys } from "./header.js";
import { Icon } from "./icons.js";
import { MarkdownProvider } from "./markdown.js";
import { speakLike } from "./languages.js";
import { flash } from "./motion.js";
import { Overview } from "./overview.js";
import { ForYou, ReplyNote, RepliesProvider, waitingForUser } from "./reply.js";
import { Timeline } from "./timeline.js";
import { say } from "./words.js";

export { selectionIn, targetOf, type Controls } from "./format.js";
export { pickDirection } from "./graph.js";
export { tickLabel, ticksFor } from "./timeline.js";

/** 화면에 적을 때 say로 옮긴다. */
export const views = ["Overview", "Graph", "Timeline"] as const;
type View = typeof views[number];

function App({ data: source, controls }: { data: MapData; controls: Controls }) {
  const data = useMemo(() => withQuestions(withTaskLabels(source)), [source]);
  const [picked, setPicked] = useState<Selection | null>(() => data.nodes.find((n) => n.id === controls.start) ?? null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [view, setView] = useState<View>(() => window.innerWidth < 900 ? "Overview" : "Graph");
  const graphActive = view === "Graph";
  const [zoom, setZoom] = useState<Zoom>(() => window.innerWidth >= 900 ? "auto" : 1);
  const [spot, setSpot] = useState<Spot | null>(null);
  const [main, width] = useWidth<HTMLDivElement>();
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [answering, setAnswering] = useState<Reveal | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  // 지운 작업만 있는 수정을 골라도 볼 것이 있게 그 작업은 함께 보여 준다.
  const nodes = useMemo(() => data.nodes.filter((n) => showRemoved || n.status !== "removed" || (spot && spotted(n, spot))), [data, showRemoved, spot]);
  const paths = useMemo(() => blockingPaths(nodes.map((n) => n.phase ? n : { ...n, phase: phaseIn(n) })), [nodes]);
  // 고른 단계의 작업이 모두 다른 단계로 넘어가면 강조도 끝난다.
  const lit = useMemo(() => {
    const ids = spot ? nodes.filter((n) => spotted(n, spot)).map((n) => n.id) : [];
    return ids.length ? new Set(ids) : null;
  }, [nodes, spot]);
  // 새로 읽은 데이터에서 상태가 바뀐 작업을 알린다. 새로 생긴 작업은 그래프가 따로 보여 준다.
  const phases = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    const next = new Map(data.nodes.map((n) => [n.id, `${n.origin} ${phaseClass(n)}`]));
    const changed = [...next].filter(([id, phase]) => phases.current.has(id) && phases.current.get(id) !== phase);
    phases.current = next;
    if (main.current) flash(main.current, new Set(changed.map(([id]) => id)));
  }, [data]);
  const sel = selectionIn(nodes, picked);
  const selected = sel?.id ?? null;
  useEffect(() => {
    if (picked && !sel) setPicked((cur) => (cur === picked ? null : cur));
  }, [picked, sel]);

  const choose = (id: string) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    const { origin, removed } = node;
    setPicked({ id, origin, removed });
    // 지운 작업은 강조하는 동안만 보일 수 있어, 고른 뒤에도 남아 있게 강조를 유지한다.
    if (removed === undefined) setSpot(null);
  };
  // 상세 패널이 닫혀 행 높이와 열 수가 바뀐 뒤에 복귀 위치를 맞춘다.
  // 지도는 Graph가 배율과 뷰포트를 반영해 직접 이동한다.
  const restoreRow = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    restoreRow.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    restoreRow.current = null;
  }, [selected]);

  // 목록과 타임라인에서도 강조한 첫 작업을 보여 준다. 접힌 완료 목록에 있으면 펼친다.
  useLayoutEffect(() => {
    if (!lit || graphActive) return;
    const row = main.current?.querySelector(":is(.mm-row, .mm-tl-row):not(.dim)");
    const group = row?.closest("details");
    if (group) group.open = true;
    row?.scrollIntoView({ block: "nearest" });
  }, [spot, view]);

  const close = () => {
    setPicked(null);
    const row = main.current?.querySelector<HTMLElement>('.mm-view:not([hidden]) [aria-pressed="true"]:is([data-node],.mm-row,.mm-tl-row)');
    const target = row ?? (trigger.current?.isConnected ? trigger.current : null);
    const focused = focusTask(target);
    if (!graphActive) restoreRow.current = focused ?? null;
  };
  const pick = (id: string) => {
    trigger.current = document.activeElement as HTMLElement;
    if (selected === id) setPicked(null);
    else choose(id);
  };
  const goTo = (id: string) => {
    trigger.current = document.activeElement as HTMLElement;
    choose(id);
    setView("Graph");
    setReveal((cur) => ({ id, seq: (cur?.seq ?? 0) + 1 }));
  };
  const compact = useCompact();
  // 넓은 창에서는 상세를 열지 않은 동안 그 자리에 에이전트 현황을 둔다.
  const crew = !compact && !sel && (hasCrew(data) || (!!controls.onReply && data.nodes.some((n) => n.kind === "approval")));
  const follow = (id: string) => (graphActive ? goTo(id) : pick(id));
  const shared = { nodes, data, selected, lit, onPick: pick };
  // 좁은 창에서는 개요 맨 위에 답장 칸이 있다. 그래프를 거치지 않고 바로 간다.
  const answer = (id: string) => {
    if (!compact || !controls.onReply || !waitingForUser(data, id)) return goTo(id);
    setPicked(null);
    setView("Overview");
    setAnswering((cur) => ({ id, seq: (cur?.seq ?? 0) + 1 }));
  };
  // 답장 칸이 옆(넓은 창)이나 바로 아래(좁은 창의 개요)에 있으면 같은 물음을 두 번 보이지 않는다.
  const answersShown = !!controls.onReply && !sel && (compact ? view === "Overview" : crew);
  const forYou = controls.onReply && <ForYou data={data} onOpen={crew ? follow : pick} focus={answering} />;
  return (
    <MarkdownProvider onImage={controls.onImage} onLink={controls.onLink}>
    <RepliesProvider onReply={controls.onReply}>
    <div class={`mm${sel ? " has-selection" : ""}`}>
      <Header data={data} controls={controls}>
        <nav class="mm-tabs" aria-label={say("Run views")}>
          {views.map((v) => (
            <button key={v} aria-pressed={v === view} onClick={() => setView(v)}>
              <Icon name={v} />{say(v)}
            </button>
          ))}
        </nav>
      </Header>
      <div class="mm-notices">
        {view !== "Overview" && <Keys data={data} spot={lit && spot} setSpot={setSpot} />}
        {!(compact && answersShown) && (view !== "Overview" || !compact || (data.messages ?? []).some(forUser)) && <Attention data={data} paths={paths} selected={selected} answersShown={answersShown} onGoTo={answer} />}
        {data.nodes.some((n) => n.status === "removed") && (
          <label class="mm-toggle">
            <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved(e.currentTarget.checked)} />
            {say("Show removed")}
          </label>
        )}
        {data.past && <p class="mm-past">{say("Earlier run. A later plan replaced it, so it no longer changes.")}</p>}
        <ReplyNote />
      </div>
      <div ref={main} class={`mm-main${sel ? " has-detail" : crew ? " has-crew" : ""}`} onKeyDown={(event) => {
        if (!sel || (event.target as HTMLElement).closest("dialog")) return;
        if (event.key === "Escape") close();
        if (event.key === "Enter" && event.altKey) {
          event.preventDefault();
          main.current?.querySelector<HTMLButtonElement>(".mm-preview")?.click();
          main.current?.querySelector<HTMLElement>("aside.mm-detail h2")?.focus();
        }
      }}>
        {/* Keep the map's search and viewport local to this plan, even between tabs. */}
        <section class="mm-view mm-graph" aria-label={say("Graph")} hidden={!graphActive}>
          {nodes.length ? <Graph {...shared} active={graphActive} paths={paths} spot={lit && spot} setSpot={setSpot} reveal={reveal} fullWidth={width} zoom={zoom} setZoom={setZoom} />
            : <p class="mm-empty">{say("No visible tasks")}</p>}
        </section>
        {!graphActive && <section class="mm-view" aria-label={say(view)}>
          {!nodes.length ? <p class="mm-empty">{say("No visible tasks")}</p>
            : view === "Overview" ? <>{!crew && !sel && forYou}{compact && <Messages data={data} recent={2} onOpen={pick} />}<Overview {...shared} paths={paths} /></>
            : <Timeline {...shared} />}
        </section>}
        {crew && <Crew data={data} onOpen={follow}>{forYou}</Crew>}
        {sel && <Detail node={sel} visibleNodes={nodes} data={data} paths={paths} onClose={close} onSelect={choose} />}
      </div>
    </div>
    </RepliesProvider>
    </MarkdownProvider>
  );
}

/** 실행 하나의 지도 전체. 같은 계획을 갱신할 때는 선택·보기·스크롤 상태를 유지한다. */
export const MapScreen = ({ data, controls }: { data: MapData | null; controls: Controls }) =>
  data ? <App key={targetOf(data, controls)} data={data} controls={controls} /> : <Empty controls={controls} />;

export function mount(el: HTMLElement, data: MapData | null, controls: Controls = {}) {
  speakLike(navigator.languages);
  let cur = { data, controls };
  const draw = () => render(<MapScreen {...cur} />, el);
  draw();
  return {
    update(next?: MapData | null, nextControls?: Controls) {
      cur = { data: next === undefined ? cur.data : next, controls: nextControls ?? cur.controls };
      draw();
    },
  };
}
