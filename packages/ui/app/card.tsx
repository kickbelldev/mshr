import type { MapData } from "@mshr/core";
import { useMemo } from "preact/hooks";
import { blockingPaths } from "@mshr/core/phase";
import { description, oneLine, phaseClass, phaseIn, summaryLine, targetOf, took, withQuestions, withTaskLabels, type Controls, type Task } from "./format.js";
import { Bar, RunTitle } from "./header.js";
import { Icon, Kind, StatusIcon } from "./icons.js";
import { MarkdownProvider } from "./markdown.js";
import { ForYou, RepliesProvider, ReplyNote } from "./reply.js";
import { say } from "./words.js";

/** 채팅 안에서 한 번에 보이는 작업 수. 나머지는 지도에서 본다. */
const ROWS_MAX = 3;

/** 지금 볼 작업: 실패한 것(끝난 실행의 이유), 도는 것. 사용자가 답할 것은 답장 칸이 따로 보인다. */
function rowsOf(data: MapData, canReply: boolean): Task[] {
  const nodes = data.nodes as Task[];
  const at = (phase: string) => nodes.filter((n) => phaseIn(n) === phase && !(canReply && n.asking));
  return [...(canReply ? [] : at("user")), ...at("failed"), ...at("working"), ...at("lead"), ...at("member")];
}

/**
 * 채팅 안의 화면: 지도 대신 이 실행이 어떻게 되고 있는지만 짧게 보인다. 답할 것은 여기서 바로 답한다.
 * 채팅은 위아래로 흐르므로 안에서 따로 스크롤하는 그래프를 두지 않는다. onOpen은 지도 전체를 연다.
 */
function Summary({ data: source, controls, onOpen }: { data: MapData; controls: Controls; onOpen: (task?: string) => void }) {
  const data = useMemo(() => withQuestions(withTaskLabels(source)), [source]);
  const paths = useMemo(() => blockingPaths(data.nodes.map((n) => ({ ...n, phase: phaseIn(n) }))), [data]);
  const rows = rowsOf(data, !!controls.onReply);
  const result = data.state === "done" && data.detail ? oneLine(data.detail) : undefined;
  return (
    <MarkdownProvider onImage={controls.onImage} onLink={controls.onLink}>
      <RepliesProvider onReply={controls.onReply}>
        <div class="mm mm-chat">
          <header class="mm-chat-head">
            <RunTitle controls={{ cwd: controls.cwd, live: controls.live }} data={data} />
            <OpenMap onOpen={onOpen} />
            <div class="mm-progress"><Bar data={data} /></div>
          </header>
          {controls.message && <p class="mm-stale" role="status">{controls.message}</p>}
          <ReplyNote />
          {controls.onReply && <ForYou data={data} onOpen={onOpen} focus={null} />}
          {result && <p class="mm-chat-result">{result}</p>}
          {rows.length > 0 && <div class="mm-chat-rows">
            {rows.slice(0, ROWS_MAX).map((n) => (
              <button key={n.id} type="button" data-row={n.id} class={`mm-row ${phaseClass(n)}`} onClick={() => onOpen(n.id)}>
                <StatusIcon node={n} />
                <span class="mm-row-text">
                  <strong>{n.title ?? n.id}</strong>
                  <span class="mm-row-meta"><Kind node={n} /><span>{phaseIn(n) === "failed" && summaryLine(n) || description(n, paths)}</span></span>
                </span>
                <span class="mm-time">{took(n, data.duration)}</span>
              </button>
            ))}
            {rows.length > ROWS_MAX && <button type="button" class="mm-more" onClick={() => onOpen()}>{say("+{n} more", { n: rows.length - ROWS_MAX })}</button>}
          </div>}
        </div>
      </RepliesProvider>
    </MarkdownProvider>
  );
}

const OpenMap = ({ onOpen }: { onOpen: () => void }) =>
  <button type="button" class="mm-btn mm-open" onClick={() => onOpen()} aria-label={say("Open the map")} title={say("Open the map")}><Icon name="expand" /></button>;

export function Card({ data, controls, onOpen }: { data: MapData | null; controls: Controls; onOpen: (task?: string) => void }) {
  if (data) return <Summary key={targetOf(data, controls)} data={data} controls={controls} onOpen={onOpen} />;
  return (
    <div class="mm mm-chat">
      <header class="mm-chat-head"><RunTitle controls={{ cwd: controls.cwd }} /><OpenMap onOpen={onOpen} /></header>
      <p class="mm-chat-result">{controls.message ?? say("No graph yet.")}</p>
    </div>
  );
}
