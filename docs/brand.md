# mshr 브랜드 가이드

## 이름

- **mshr**: musher(썰매꾼)에서 모음을 뺀 이름. 읽을 때는 "머셔".
- **msh**: CLI 명령. 썰매꾼이 개 팀에게 외치는 "mush!"이기도 하다.
- **@mshr**: npm 스코프. 패키지는 `@mshr/cli`, `@mshr/core`, `@mshr/project`, `@mshr/ui`, `@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code`, `@mshr/term-<name>`.
- 문장 안에서도 항상 소문자로 쓴다 (`mshr`, `msh`). 문장 첫머리여도 대문자로 바꾸지 않는다.

## 이야기

썰매꾼은 길을 정하고 지시를 내리고, 개 팀이 실제로 썰매를 끈다. mshr에서 에이전트는 계획과 판단을 맡고, 셸·테스트·빌드는 런타임이 그래프를 따라 병렬로 실행한다. 에이전트에게는 짧은 요약만 돌아온다.

이 이야기는 소개 문구와 로고에만 쓴다. **CLI, 문서, 스킬의 개념 용어는 브랜드 어휘가 아니라 명확한 기술 용어로 쓴다.** 노드, 그래프, 실행, 캐시, 팀, 역할, 멤버, 리드처럼 쓰고, 썰매개·트레일 같은 말로 바꾸지 않는다.

## 문구

| 용도 | 영어 | 한국어 |
|---|---|---|
| 태그라인 | The agent drives. The graph pulls. | 에이전트는 판단하고, 작업은 그래프가 끈다. |
| 한 줄 소개 | A task graph runtime for Claude Code, Codex, Cursor and other agents. | Claude Code, Codex, Cursor 같은 AI 에이전트가 쓰는 작업 그래프 런타임. |
| `@mshr/cli` 설명 | msh: run multi-step agent work as a task graph. Parallel shell steps, content-hash caching, and short summaries back to the agent. | |
| `@mshr/core` 설명 | Task graph engine behind msh: graph model, validation, patch operations, scheduler, content-hash cache, event log. | |
| `@mshr/project` 설명 | The project layer of mshr: projects, works, worktrees and skills that outlive a single task graph. | |

## 로고

| 파일 | 용도 |
|---|---|
| `assets/brand/logo-light.svg` | 밝은 배경용 로고 (심볼 + 워드마크) |
| `assets/brand/logo-dark.svg` | 어두운 배경용 로고 |
| `assets/brand/app-icon.svg` | 먹색 바탕에 네 색 줄 (기본 심볼, 앱 아이콘) |
| `assets/brand/mark.svg` | 바탕 없이 네 색 줄만. 어두운 배경에만 쓴다 |
| `assets/brand/mark-ink.svg`, `mark-white.svg` | 한 색 줄 (밝은 배경 흑색, 어두운 배경 흰색) |
| `assets/brand/small/` | 16·24·32px용 심볼(SVG)과 파비콘(PNG, `favicon.ico`) |
| `assets/brand/social-preview.png` | GitHub 소셜 미리보기 (1280×640) |

- 심볼: 비스듬히 꼰 줄. 네 가닥이 나란히 가면서 한 줄이 되어, 병렬로 도는 작업이 모여 일 하나를 끄는 모습을 나타낸다.
- 가닥마다 색이 다르고, 위에서부터 Lemon, Lime, Mint, Sky 순서다. 순서를 바꾸거나 한 가닥만 떼어 쓰지 않는다.
- 노란 가닥은 흰 배경에서 흐려지므로 밝은 배경에서는 먹색 바탕이 있는 심볼을 쓴다. 바탕 둘레의 얇고 밝은 테두리는 어두운 배경에 묻히지 않게 하는 것이니 빼지 않는다.
- 16·24·32px에서는 축소본 대신 `small/`을 쓴다. 가닥이 붙어 보이지 않게 틈을 넓히고 줄을 키운 것이고, 바탕은 한 색이다.
- 워드마크: Inter Display Bold(OFL)를 자간 -3%로 좁혀 윤곽선으로 바꾼 것이라 글꼴 설치 없이 보인다.
- 로고 둘레에 심볼 높이의 1/4 이상 여백을 둔다. 늘리거나 기울이거나 색을 바꾸지 않는다.

## 색

| 이름 | 값 | 쓰임 |
|---|---|---|
| Lemon | `#FFE14D` | 심볼의 첫째 가닥 |
| Lime | `#A6E84F` | 심볼의 둘째 가닥, 어두운 배경의 강조 |
| Mint | `#3FD6A0` | 심볼의 셋째 가닥, 색 하나만 정할 때의 대표색(플러그인의 `brandColor`) |
| Sky | `#35C3EC` | 심볼의 넷째 가닥 |
| Tile | `#2A2E38` → `#14161C` | 심볼의 바탕 (위에서 아래로) |
| Ink | `#14161B` | 밝은 배경의 글자 |
| Snow | `#F4F4F1` | 어두운 배경의 글자 |
| Night | `#0E1014` | 어두운 배경 |

네 색은 심볼과 강조에만 쓰고, 본문 글자색으로 쓰지 않는다. 지도와 앱 화면의 색은 작업 상태를 나타내므로 거기서는 심볼 밖에 쓰지 않는다.

## 글꼴

- 워드마크: Inter Display Bold
- 본문, 제목: Inter
- 코드, 명령: JetBrains Mono
