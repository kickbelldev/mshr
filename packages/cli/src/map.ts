import type { MapData } from "@mshr/core";

import { MAP_UI_CSS, MAP_UI_JS } from "./ui.generated.js";

/**
 * msh map: 실행 기록을 한 장짜리 HTML로 그린다 (외부 파일·네트워크 없이 열린다).
 * 그리는 쪽은 packages/cli/ui (Preact 앱). msh mcp의 앱 화면도 같은 UI를 쓴다.
 */
export function renderMapHtml(data: MapData): string {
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
mshrMap.mount(document.getElementById("app"), JSON.parse(document.getElementById("data").textContent));</script>
</body>
</html>
`;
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
