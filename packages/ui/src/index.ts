// @mshr/ui: mshr 실행 지도 화면. Node 쪽에서 HTML로 싣는 함수와 MCP 서버와의 약속을 내보낸다.
// 브라우저 코드는 app/에 있고, 빌드가 한 덩어리 JS·CSS로 묶어 src/app.generated.ts에 넣는다.
export { MAP_DATA_TOOL, MAP_IMAGE_TOOL, MAP_REPLY_TOOL, MAP_RUNS_TOOL, nextMapQuery } from "./contract.js";
export type { MapContent, MapImageArgs, MapReplyArgs, MapReplyStatus, MapResult, MapTarget, RunItem } from "./contract.js";
export { mapImages } from "./markdown.js";
export { isMapViewUri, MAP_VIEW_META, MAP_VIEW_MIME, MAP_VIEW_URI, mapServedHtml, mapViewHtml, renderMapHtml } from "./page.js";
