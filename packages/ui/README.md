# @mshr/ui

[mshr](https://github.com/kickbelldev/mshr) 실행 지도 화면: 그래프, 시도별 시간 막대, 노드 요약·비용. `msh map`의 HTML 한 장과 `msh mcp`의 MCP Apps 화면(Claude 사이드 패널, ChatGPT·Codex 사이드바)이 같은 화면을 쓴다. 대부분은 `msh` 명령([`@mshr/cli`](https://www.npmjs.com/package/@mshr/cli))으로 쓴다.

- `renderMapHtml(data)`: 지도 데이터(`@mshr/core`의 `MapData`)를 실은 한 장짜리 HTML
- `mapViewHtml(version)`, `MAP_VIEW_URI`, `isMapViewUri(uri)`, `MAP_VIEW_MIME`: MCP Apps 화면과 그 주소
- `MAP_DATA_TOOL`, `MapContent`, `MapResult`: 화면이 지도 데이터를 받는 도구 이름과 결과 모양 (MCP 서버가 맞출 약속)

화면 코드는 `app/`(Preact)에 있고, 빌드가 JS·CSS를 한 덩어리로 묶어 HTML에 인라인으로 싣는다. 외부 파일이나 네트워크 없이 열린다.

라이선스 MIT.
