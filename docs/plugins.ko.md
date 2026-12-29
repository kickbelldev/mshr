# 데스크톱 앱 플러그인

[English](plugins.md) · 한국어

mshr는 `plugin/` 폴더 하나를 Claude와 Codex/ChatGPT 양쪽 플러그인으로, `plugin-antigravity/`를 Antigravity 플러그인으로 배포한다. 설치하면 바로 쓸 수 있게 필요한 것을 모두 담는다. 설치 명령은 [README](../README.ko.md#설치)에 있고, `msh setup`은 깔린 앱을 찾아 같은 일을 한 번에 한다.

| 들어 있는 것 | 하는 일 | 쓰는 앱 |
| --- | --- | --- |
| `bin/msh`, `lib/msh.mjs` | packages/cli를 한 파일로 묶은 msh (Node.js 24+만 필요). Claude Code는 `bin/`을 PATH에 올려 바로 쓰고, Claude·Codex/ChatGPT 모두 `bin/msh mcp`로 MCP 서버를 띄운다 | 전부 |
| `lib/THIRD-PARTY-NOTICES.txt` | `lib/msh.mjs`에 묶인 오픈소스 패키지와 로고의 라이선스 고지. 실제로 묶인 것에서 만든다 | 전부 |
| `skills/` | 그래프 실행·위임 지침(run-task-graph)과 기존 그래프 점검 지침(inspect-task-graph) | 전부 |
| `agents/mshr-step.md` | `@mshr/claude-code`의 `plugin.agents()`에서 생성되는 서브에이전트 정의 (`--subagent mshr:mshr-step`) | Claude Code |
| `hooks/pane.tsx`, `hooks/{headline,latest,phase}.ts` | **mshr 패널**: 대화 옆에 그래프 노드 상태를 띄운다. 에이전트가 msh를 부르면 열리고, 실행 중에는 2초·대기 중에는 10초마다 갱신한다. `/mshr-pane`으로 다시 연다. 어느 그래프를 보일지는 셸 명령을 해석하지 않고 msh가 세션마다 적은 실제 호출(`msh last`)을 따른다 (`hooks/latest.ts`는 `packages/core/src/latest.ts` 사본) | Claude Code (데스크톱 앱, VS Code, 넓은 터미널, 모바일) |
| `msh mcp` (Claude는 plugin.json의 `mcpServers`, Codex는 `.mcp.json`) | 얇은 로컬 MCP 서버. `msh` 도구(아무 msh 명령), `mshr_map` 도구(실행 지도 화면을 띄우고 상태 글을 돌려줌), 화면만 부르는 `mshr_map_data`(지도 데이터)와 `mshr_map_runs`(작업 목록) | 셸 없는 앱, 화면을 그리는 앱 |
| `.claude-plugin/plugin.json` | Claude 매니페스트 | Claude |
| `.codex-plugin/plugin.json` | Codex/ChatGPT 매니페스트. `hooks`를 비워 두어 Claude용 `hooks/hooks.json`을 읽지 않게 한다 (Codex는 `modules`를 모른다고 경고한다) | Codex, ChatGPT |

### Antigravity 플러그인 (`plugin-antigravity/`)

Claude Code와 Antigravity는 둘 다 플러그인의 `agents/*.md`를 서브에이전트로 읽지만 형식이 다르다 (Antigravity는 `tools` 허용 목록에 자기 도구 이름을 쓰고 `mainAgent`, `model: flash|pro`를 둔다). 한 폴더에 두면 서로 상대의 정의를 고장 난 에이전트로 읽으므로 폴더를 나눴다. 커넥터가 `ClientConnector.plugin.dir`로 자기 폴더를 밝히고, 번들러가 폴더마다 `agents/`를 만든다.

| 들어 있는 것 | 출처 |
| --- | --- |
| `.antigravity-plugin/plugin.json` | 손으로 쓴 매니페스트 (version만 번들러가 맞춘다) |
| `mcp_config.json` | `node ${PLUGIN_ROOT}/lib/msh.mjs mcp` (Antigravity는 `command: "node"`면 내장 Node로 띄운다) |
| `agents/mshr-step{,-fast,-deep}.md` | `@mshr/antigravity`의 `plugin.agents()` (`msh connect antigravity`와 같은 내용). 리드가 `--subagent`에 목록의 이름을 지정하면 그 정의와 모델을 그대로 쓴다 |
| `skills/` | 저장소의 두 그래프 스킬과 부록 |
| `lib/msh.mjs`, `bin/msh`, `assets/icon.png` | `plugin/`의 사본 (`scripts/plugin-agents.mjs`의 `MIRRORED`) |

설치: `agy plugin install ./plugin-antigravity` (`agy plugin validate ./plugin-antigravity --strict`로 먼저 검사). 앱에서는 Customizations > Marketplace. `agy` 1.6.5는 README처럼 GitHub 하위 폴더 주소에서도 바로 설치한다. 저장소 전체 주소를 주면 Claude용 `plugin/`까지 설치하니 쓰지 않는다.

마켓플레이스 파일은 저장소 루트에 있다: `.claude-plugin/marketplace.json`(Claude), `.agents/plugins/marketplace.json`(Codex).

Claude Code·Codex·Antigravity에서는 `--subagent <type>`으로 전체 작업에 한 종류를 쓰거나 `--subagent fast=quick,deep=expert,default=regular`에 세션의 에이전트 이름을 넣어 등급별로 고른다. 빠진 등급은 default 항목을 거쳐 프로젝트·내장 에이전트로 대체한다. T3 Code에서는 `--provider <id>`로 자식 스레드의 인스턴스를 고른다.

## 화면은 어디에 뜨나

- **Claude Code**: 플러그인 패널(`hooks/pane.tsx`)이 사이드 패널로 뜬다. 터미널은 144칸 이상일 때 스스로 열리고, 좁으면 `/mshr-pane`으로 연다.
- **Claude 데스크톱·웹 채팅**: `mshr_map`의 MCP Apps 화면이 대화 안에 뜨고, "Side panel" 버튼으로 사이드 패널(전체 화면 모드)로 옮긴다.
- **ChatGPT**: 같은 화면에 `entrypoints: [{ type: "global" }]`를 달아 사이드바 앱으로 뜨게 했다 (Plugin Extensions). 로컬 stdio 서버로 뜨는지는 아직 확인하지 못했다.
- **Antigravity 앱 (v2.34+)**: `mshr_map`에 `_meta["com.google.antigravity/ui"].entrypoints`로 `aux_pane`(대화 옆 패널, 에이전트가 다시 부르면 열린 탭을 갱신)과 `global`(왼쪽 Plugins의 전체 화면)을 단다. Antigravity CLI·IDE는 화면 없이 상태 글만 쓴다.
- **Codex 앱**: MCP Apps 렌더링이 버전에 따라 안 된다는 보고가 있다 (openai/codex#21019). 화면이 안 떠도 `mshr_map`은 상태를 텍스트로 돌려준다.
- **지도 데이터 전달**: ChatGPT·Codex의 MCP Apps 브리지는 화면에 넘기는 도구 결과에서 `_meta`를 버린다. 그래서 `mshr_map`은 상태 글과 볼 대상(프로젝트·그래프)만 돌려주고, 화면이 앱 전용 도구 `mshr_map_data`(`_meta.ui.visibility: ["app"]`, `openai/visibility: private`)를 직접 불러 `structuredContent.map`으로 지도 데이터를 받는다. 호스트마다 길이 다르지 않게 Claude에서도 같은 길을 쓴다. 볼 그래프가 없는지(msh 종료 코드 2)는 두 도구가 같은 기준으로 가리고, 화면이 도구를 부르지 못하면 그 이유와 `mshr_map`의 상태 글을 대신 보인다.
- **화면 주소**: ChatGPT·Codex는 화면 HTML을 주소(`ui://…`)로 캐시해 플러그인을 다시 설치해도 옛 화면을 띄운다. 그래서 주소에 화면 코드의 해시를 넣는다(`ui://mshr/map-<해시>.html`). 이전 버전의 해시 주소와 해시 없는 옛 주소 `ui://mshr/map.html`도 `isMapViewUri`로 받아 지금 화면을 돌려준다.

채팅 안에서는 짧은 요약만 보인다: 진행 상황, 그 자리에서 답할 수 있는 질문과 승인, 도는 단계와 실패한 단계, 마지막 결과. 단계나 펼치기 버튼을 누르면 사이드 패널로 옮겨 지도를 연다. 사이드 패널과 전체 화면에는 화면이 둘 있다: 최근에 msh를 쓴 프로젝트의 작업 목록과 각각의 결과, 그리고 실행 하나의 지도. 사이드바처럼 직접 열면 목록부터, 에이전트가 프로젝트를 정해 열면 그 지도부터 보인다. 두 자리는 앱이 알려 주는 `displayMode`(`inline`, `fullscreen`)로 구분한다. Claude와 ChatGPT의 문서에서 확인했다. Antigravity 문서에는 어떤 값을 주는지 없고, 앱에서 확인하지 못했다.

이 화면은 영어, 한국어, 일본어, 중국어(간체와 번체), 스페인어, 프랑스어, 독일어, 브라질 포르투갈어로 나온다. 앱이 알려 주는 언어(MCP Apps 호스트 컨텍스트의 `locale`, ChatGPT는 `window.openai.locale`도)를 따르고, 알려 주지 않으면 브라우저의 언어를 따른다. 그 밖의 언어면 영어로 나온다. 에이전트가 쓴 글은 쓴 그대로 보이고, Claude Code의 플러그인 패널과 터미널 출력은 영어다.

읽기 전용 명령 외의 msh 명령이 성공할 때마다 그 프로젝트를 `projects.json`에 기록한다. 이 파일은 `$MSHR_STATE_DIR`, 없으면 `$XDG_STATE_HOME/mshr`, 그것도 없으면 `~/.local/state/mshr`에 있다. 실행 중인 노드가 있으면 3초(`live`), 대기·미실행 노드가 있으면 10초(`open`, 첫 프로젝트가 아직 없을 때는 5초)마다 `mshr_map_data`를 다시 불러 갱신한다.

## 고친 뒤 플러그인에 반영하기

`plugin/lib/msh.mjs`, `plugin/skills/`, `plugin/agents/`, `plugin/hooks/{headline,latest,phase}.ts`, 세 매니페스트의 `version`, 그리고 `plugin-antigravity/`의 `agents/`, `skills/`, `lib/`, `bin/`, `assets/`는 생성물이다. CLI나 스킬, 커넥터 서브에이전트를 바꿨으면:

```sh
pnpm verify                   # 빌드 → 번들(plugin/lib/msh.mjs, plugin/skills/, plugin/agents/, hooks/{headline,latest,phase}.ts, version) → 테스트
pnpm typecheck                # 패키지·UI 앱 타입 검사
claude plugin test plugin     # 패널 테스트
claude plugin validate plugin
```

`pnpm test`는 `plugin.test.ts`를 통해 번들 최신 여부(`--check`), 매니페스트 버전, 스킬 사본, `plugin/agents/`, `hooks/{headline,latest,phase}.ts`, MCP 아이콘이 소스와 일치하는지 확인한다. `pnpm release`·`pnpm release:check`도 `pnpm verify`(빌드 → 번들 → 테스트)로 시작하므로, 버전을 올린 직후에도 새 번들로 테스트한다.

## 확인한 것과 못 한 것

- 확인: Claude Code에 `--plugin-dir plugin`으로 올려 `msh`가 PATH에 잡히고, MCP 서버가 붙고 `mshr_map`이 응답하는 것. 패널 훅이 로드되는 것과 패널 테스트(네 화면 종류). 지도 화면을 가짜 호스트에 띄워 초기화, 테마, 새로 고침이 도는 것.
- MCP 설정을 둘로 나눈 이유: Claude는 `${CLAUDE_PLUGIN_ROOT}`만 펼치고 모르는 `${PLUGIN_ROOT}`가 있으면 설정을 잘못됐다고 기록한다. Codex(0.172)는 `${CLAUDE_PLUGIN_ROOT}`를 펼치지 않고 MCP 프로세스에 환경 변수도 거의 주지 않는다(직접 띄워 확인). 그래서 Claude는 `.claude-plugin/plugin.json` 안의 `mcpServers`를 쓰고(그러면 `.mcp.json`은 읽지 않는다), Codex용 `.mcp.json`은 `"cwd": "."`(플러그인 폴더)에서 `./bin/msh mcp`를 띄운다. Codex(ChatGPT 앱 26.1120)는 `.mcp.json`의 `${PLUGIN_ROOT}`를 펼치지 않고 cwd에 글자 그대로 붙여서 서버가 ENOENT로 못 떴다.
- 아직: 실제 Claude 데스크톱·ChatGPT·Codex·Antigravity 앱에 설치해 화면이 뜨는 것. Antigravity 내장 Node가 msh가 요구하는 버전(24+)인지도 확인 전이다. Codex 앱은 떠 있는 MCP 서버의 도구 목록에서 `_meta["openai/ui"].entrypoints`를 읽어 사이드바 앱을 찾는다(앱 번들에서 확인, 원격 서버 제한은 없었다).
