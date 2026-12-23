# @mshr/ui

[mshr](https://github.com/kickbelldev/mshr) 실행 지도 화면: 그래프, 시도별 시간 막대, 노드 요약·비용. `msh map`의 HTML 한 장과 `msh mcp`의 MCP Apps 화면(Claude 사이드 패널, ChatGPT·Codex 사이드바)이 같은 화면을 쓴다. 대부분은 `msh` 명령([`@mshr/cli`](https://www.npmjs.com/package/@mshr/cli))으로 쓴다.

좁은 패널은 Overview에서 실패·실행·대기·차단 작업을 먼저 보여 주고 완료된 작업을 접는다. 넓은 화면은 Graph에서 시작한다. Graph는 같은 모양으로 반복되는 갈래를 표 하나로 묶고, 실행 중에 추가된 작업에 `new`를 붙인다. 머리말의 단계별 개수나 Edits 목록을 고르면 해당 작업만 도드라진다. 배경을 끌거나 Ctrl/⌘+휠로 이동하고 확대한다. Timeline에서는 각 시도와 대기 시간을 볼 수 있다. 작업을 선택하면 좁은 창에서는 하단 요약의 Details로, 넓은 창에서는 오른쪽 패널로 결과를 확인한다.

- `renderMapHtml(data, images?)`: 지도 데이터(`@mshr/core`의 `MapData`)와 글에 든 그림을 실은 한 장짜리 HTML
- `mapImages(data)`: 지도의 글이 가리키는 이 컴퓨터의 그림 경로
- `mapViewHtml(version)`, `MAP_VIEW_URI`, `isMapViewUri(uri)`, `MAP_VIEW_MIME`: MCP Apps 화면과 그 주소
- `MAP_DATA_TOOL`, `MAP_IMAGE_TOOL`, `MapContent`, `MapResult`: 화면이 지도 데이터와 그림을 받는 도구 이름과 결과 모양 (MCP 서버가 맞출 약속)

화면 코드는 `app/`(Preact)에 있고, 빌드가 JS·CSS를 한 덩어리로 묶어 HTML에 인라인으로 싣는다. 외부 파일이나 네트워크 없이 열린다.

라이선스 MIT.
