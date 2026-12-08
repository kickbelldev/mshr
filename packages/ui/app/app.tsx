/**
 * mshr 실행 지도 UI (Preact). msh map의 HTML 한 장과 MCP 앱 화면(Claude 사이드 패널, ChatGPT·Codex 사이드바)이 같이 쓴다.
 * 데이터(MapData)가 바뀌면 update()로 넘긴다: 바뀐 부분만 다시 그리고, 스크롤·고른 노드·펼침 상태는 그대로 둔다.
 * 이 폴더(@mshr/ui의 app/)는 브라우저 코드만 둔다. HTML에 싣는 쪽은 src/page.ts.
 */
import type { MapData } from "@mshr/core";
import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { Detail } from "./detail.js";
import { selectionIn, targetOf, type Controls, type Reveal, type Selection } from "./format.js";
import { Graph } from "./graph.js";
import { Empty, Header } from "./header.js";
import { Timeline } from "./timeline.js";

export { selectionIn, targetOf, type Controls } from "./format.js";
export { pickDirection } from "./graph.js";
export { tickLabel, ticksFor } from "./timeline.js";

function App({ data, controls }: { data: MapData; controls: Controls }) {
  const [picked, setPicked] = useState<Selection | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const nodes = useMemo(() => data.nodes.filter((n) => showRemoved || n.status !== "removed"), [data, showRemoved]);
  // 그래프·상세·타임라인·할 일 줄은 모두 이 값 하나를 쓴다.
  const sel = selectionIn(nodes, picked);
  const selected = sel?.id ?? null;
  // 고른 노드가 사라졌으면 선택을 푼다. 그리는 중에 상태를 바꾸지 않고 그린 뒤에 푼다.
  useEffect(() => {
    if (picked && !sel) setPicked((cur) => (cur === picked ? null : cur));
  }, [picked, sel]);
  const choose = (id: string, toggle: boolean) => {
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    const { origin, removed } = node;
    setPicked((cur) => (toggle && cur?.id === id ? null : { id, origin, removed }));
  };
  const pick = (id: string) => choose(id, true);
  // 선택과 보여 주기는 따로: 고르기만 하는 곳(그래프·타임라인)은 화면을 옮기지 않고, 할 일 줄처럼 "그 노드로 가기"인 곳만
  // 보여 달라고 요청한다. 요청마다 번호가 달라서 같은 노드를 다시 눌러도 다시 넘긴다.
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const goTo = (id: string) => {
    choose(id, false);
    setReveal((cur) => ({ id, seq: (cur?.seq ?? 0) + 1 }));
  };

  return (
    <div class="mm">
      <Header data={data} controls={controls} selected={selected} onGoTo={goTo} />
      <div class={`mm-main${sel ? " has-detail" : ""}`}>
        <section class="mm-card mm-graph">
          <div class="mm-card-head">
            <h2>Graph</h2>
            {data.nodes.some((n) => n.status === "removed") && (
              <label class="mm-toggle">
                <input type="checkbox" checked={showRemoved} onChange={(e) => setShowRemoved((e.target as HTMLInputElement).checked)} />
                removed nodes
              </label>
            )}
          </div>
          <Graph nodes={nodes} selected={selected} reveal={reveal} onPick={pick} />
        </section>
        {sel && <Detail node={sel} data={data} onClose={() => setPicked(null)} />}
      </div>
      <section class="mm-card">
        <div class="mm-card-head">
          <h2>Timeline</h2>
          <div class="mm-legend">
            <span><i class="k-ok" />done</span>
            <span><i class="k-fail" />failed</span>
            <span><i class="k-cache" />cached</span>
            <span><i class="k-work" />running</span>
            <span><i class="k-wait" />waiting</span>
          </div>
        </div>
        <Timeline nodes={nodes} data={data} selected={selected} onPick={pick} />
      </section>
    </div>
  );
}

/** data가 null이면 controls.message와 조작만 그린다. update(null, …)로 그래프 없는 화면으로 바꿀 수 있다. */
export function mount(el: HTMLElement, data: MapData | null, controls: Controls = {}) {
  let cur = { data, controls };
  const draw = () =>
    render(cur.data ? <App key={targetOf(cur.data, cur.controls)} data={cur.data} controls={cur.controls} /> : <Empty controls={cur.controls} />, el);
  draw();
  return {
    update(next?: MapData | null, nextControls?: Controls) {
      cur = { data: next === undefined ? cur.data : next, controls: nextControls ?? cur.controls };
      draw();
    },
  };
}
