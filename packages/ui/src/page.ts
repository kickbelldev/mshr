import { createHash } from "node:crypto";

import type { MapData } from "@mshr/core";

import { MAP_UI_CSS, MAP_UI_JS } from "./app.generated.js";

/**
 * 지도 화면을 담는 HTML. 모두 외부 파일·네트워크 없이 열린다 (JS와 CSS를 인라인으로 싣는다).
 *  - renderMapHtml: msh map이 쓰는 한 장짜리 HTML (데이터와, 글에 든 그림을 함께 싣는다. images: 글에 적힌 주소 → data: 주소)
 *  - mapViewHtml: msh mcp가 내려주는 MCP Apps 화면 (호스트와 연결해 데이터를 스스로 받는다)
 *  - mapServedHtml: msh map --serve가 내주는 화면 (로컬 서버에서 데이터를 받고 답을 보낸다)
 * 그리는 쪽은 app/ (Preact 앱).
 */
export function renderMapHtml(data: MapData, images: Record<string, string> = {}): string {
  const title = `mshr map${data.graph ? ` · ${data.graph}` : ""}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${MAP_UI_CSS}</style>
</head>
<body>
<div id="app"></div>
<script id="data" type="application/json">${scriptJson(data)}</script>
<script>${scriptSafe(MAP_UI_JS)}
mshrMap.mount(document.getElementById("app"), JSON.parse(document.getElementById("data").textContent)${Object.keys(images).length ? `, mshrMap.embedded(${scriptJson(images)})` : ""});</script>
</body>
</html>
`;
}

/**
 * 화면과 함께 내려 앱에 알리는 것: 에이전트가 mshr_map을 부르면 누르지 않아도 옆 패널에 연다.
 * ui.preferredDisplayMode는 Claude, openai/ui는 ChatGPT·Codex가 읽는다. 두 곳 모두 옆 패널을 fullscreen이라고 부른다.
 * 화면이 스스로 옮겨 달라고 하는 것(ui/request-display-mode)은 방금 누른 것이 없으면 거절되므로 여기서만 정할 수 있다.
 */
export const MAP_VIEW_META = {
  ui: { prefersBorder: false, preferredDisplayMode: "fullscreen" },
  "openai/ui": { availableDisplayModes: ["inline", "fullscreen"], preferredDisplayMode: "fullscreen" },
  "openai/widgetPrefersBorder": false,
};

/**
 * MCP Apps 화면의 주소. 화면 코드나 함께 내리는 설정이 바뀌면 주소도 바뀐다: ChatGPT·Codex는 화면을 주소로 캐시해서,
 * 같은 주소면 플러그인을 다시 설치해도 옛 화면을 그대로 띄운다.
 */
export const MAP_VIEW_URI = `ui://mshr/map-${createHash("sha256").update(MAP_UI_JS).update(MAP_UI_CSS).update(JSON.stringify(MAP_VIEW_META)).digest("hex").slice(0, 12)}.html`;
/**
 * 지도 화면의 주소인지. 주소는 화면 코드마다 바뀌지만 가리키는 화면은 하나다:
 * 호스트가 예전 대화에 저장해 둔 옛 주소(이전 버전의 해시, 해시 없는 ui://mshr/map.html)로 다시 읽어도 지금 화면을 준다.
 * 그래서 주소 목록을 쌓지 않고 모양으로 판정한다. 화면을 내주는 쪽(msh mcp)은 이것만 쓴다.
 */
export function isMapViewUri(uri: unknown): uri is string {
  return typeof uri === "string" && /^ui:\/\/mshr\/map(?:-[0-9a-f]{12})?\.html$/.test(uri);
}
export const MAP_VIEW_MIME = "text/html;profile=mcp-app";

/** MCP Apps 화면 (Claude 사이드 패널·대화 안 화면, ChatGPT·Codex 사이드바). */
export function mapViewHtml(version: string): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>mshr map</title>
<style>${MAP_UI_CSS}</style>
</head>
<body><div id="app"></div>
<script>${scriptSafe(MAP_UI_JS)}</script>
<script>mshrMap.connect(document.getElementById("app"), ${scriptJson(version)});</script>
</body></html>
`;
}

/** msh map --serve가 내주는 화면. 데이터는 싣지 않는다: 화면이 주소의 열쇠로 직접 읽는다. */
export function mapServedHtml(version: string): string {
  return mapViewHtml(version).replace("mshrMap.connect(", "mshrMap.serve(");
}

/** <script> 안에 넣는 JSON: </script>와 줄 구분 문자(U+2028/9)를 끊지 않게 바꾼다. */
export function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** 인라인 스크립트 본문에 </script가 나오지 않게 한다. */
export function scriptSafe(js: string): string {
  return js.replace(/<\/script/gi, "<\\/script");
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}
