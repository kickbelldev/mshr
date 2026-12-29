import type { MapData, RunSummary, UserReply } from "@mshr/core";

/**
 * 지도 화면과 MCP 서버(@mshr/cli의 msh mcp) 사이의 약속. 양쪽이 이 파일만 보고 맞춘다.
 *
 * 화면은 MAP_DATA_TOOL을 직접 불러 structuredContent.map으로 지도 데이터를 받는다.
 * 도구 결과의 _meta에 싣지 않는다: ChatGPT·Codex의 MCP Apps 브리지는 화면에 넘기는 결과에서 _meta를 버린다.
 * 에이전트가 부르는 mshr_map 결과는 무엇을 볼지(cwd, graph)만 정하고 map은 싣지 않는다.
 */
export const MAP_DATA_TOOL = "mshr_map_data";

/** 작업 목록을 읽는 도구. 화면만 부른다. 최근에 msh를 쓴 프로젝트들의 실행을 structuredContent.runs로, 최근에 바뀐 것부터 받는다. */
export const MAP_RUNS_TOOL = "mshr_map_runs";
/** 목록의 한 줄: 어느 프로젝트의 실행인지와 core의 요약 (runs.ts). */
export interface RunItem extends RunSummary {
  cwd: string;
}

/**
 * 사용자가 화면에서 한 답을 기록하는 도구. 화면만 부른다: 이 도구로 온 답은 사용자가 직접 한 것으로 기록된다 (core의 user-reply.ts).
 * 볼 대상을 추측하지 않는다: 화면이 보여 주던 프로젝트·그래프·계획을 그대로 보낸다.
 */
export const MAP_REPLY_TOOL = "mshr_map_reply";
export type MapReply = UserReply;
export interface MapReplyArgs {
  cwd: string;
  graph: string;
  plan: string;
  reply: MapReply;
}
/** recorded: 기록했다. changed: 이미 답했거나 물음이 바뀌어 기록하지 않았다. failed: 기록하지 못했다. */
export type MapReplyStatus = "recorded" | "changed" | "failed";

/**
 * 화면의 글에 든 그림을 읽는 도구. 화면만 부른다. src는 글에 적힌 그대로이고,
 * 서버는 그 그래프의 글이 실제로 가리키는 그림만 읽는다 (markdown.ts의 mapImages).
 */
export const MAP_IMAGE_TOOL = "mshr_map_image";
export interface MapImageArgs {
  cwd: string;
  graph: string;
  plan?: string;
  src: string;
}

/** plan: 지난 실행을 볼 때만. 없으면 그래프의 지금 계획을 본다 (계획이 바뀌면 새 계획으로 따라간다). */
export type MapTarget = { cwd?: string; graph?: string; plan?: string };

/** mshr_map·MAP_DATA_TOOL 결과의 structuredContent. */
export interface MapContent {
  /** 본 프로젝트 폴더 */
  cwd?: string;
  /** 호출이 폴더를 직접 줬는지 (아니면 최근 프로젝트로 골랐다) */
  picked?: boolean;
  /** 본 그래프. ""는 기본 그래프, null은 볼 그래프가 아직 없음 */
  graph?: string | null;
  /** 다음 조회에 그대로 보낼 인자. 이전 서버는 이 필드를 생략한다. */
  nextQuery?: MapTarget;
  /** 실행 중인 노드가 있어 자주 다시 읽어야 한다 */
  live?: boolean;
  /** 아직 끝나지 않았다 (가끔 다시 읽는다) */
  open?: boolean;
  /** 그리지 못한 이유. 에이전트도 읽는 글이라 영어다. */
  error?: string;
  /** 그 이유가 아직 그래프가 없다는 것이다. 화면은 error 대신 자기 말로 알린다. */
  absent?: boolean;
  /** mshr_map만: 상태 글 */
  status?: string;
  /** MAP_REPLY_TOOL만: 답을 기록했는지 */
  reply?: MapReplyStatus;
  /** MAP_IMAGE_TOOL만: data: 주소로 된 그림. 읽지 못했으면 없다. */
  image?: string;
  /** MAP_RUNS_TOOL만: 작업 목록 */
  runs?: RunItem[];
  /** MAP_DATA_TOOL만: 지도 데이터 */
  map?: MapData | null;
}

/** 도구 결과 (MCP tools/call result) */
export interface MapResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: MapContent;
}

/** 그래프가 없고 프로젝트를 자동으로 골랐으면 다음 조회에서도 최근 프로젝트를 찾는다. */
export function nextMapQuery(selection: Pick<MapContent, "cwd" | "picked" | "graph">, missing: boolean): MapTarget {
  return {
    ...(selection.cwd && !(missing && selection.picked === false) ? { cwd: selection.cwd } : {}),
    ...(selection.graph != null ? { graph: selection.graph } : {}),
  };
}
