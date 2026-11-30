# mshr 브랜드 가이드

## 이름

- **mshr**: musher(썰매꾼)에서 모음을 뺀 이름. 읽을 때는 "머셔".
- **msh**: CLI 명령. 썰매꾼이 개 팀에게 외치는 "mush!"이기도 하다.
- **@mshr**: npm 스코프. 패키지는 `@mshr/cli`, `@mshr/core`, `@mshr/term-<name>`.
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

## 로고

| 파일 | 용도 |
|---|---|
| `assets/brand/logo-light.svg` | 밝은 배경용 로고 (심볼 + 워드마크) |
| `assets/brand/logo-dark.svg` | 어두운 배경용 로고 |
| `assets/brand/mark-light.svg`, `mark-dark.svg` | 심볼만 (아바타, 파비콘, 작은 자리) |
| `assets/brand/social-preview.png` | GitHub 소셜 미리보기 (1280×640) |

- 심볼: 썰매 활주부 위에 작은 작업 그래프가 실려 있다. 썰매꾼은 터미널 프롬프트와 커서(`>▌`)이고, 그래프가 갈라져 병렬로 달린 끝의 노드는 썰매를 끄는 개(귀 처진 개 얼굴)다. 에이전트는 셸에서 지시하고, 그래프가 끈다는 이야기다.
- 워드마크: JetBrains Mono ExtraBold(OFL)를 윤곽선으로 바꾼 것이라 글꼴 설치 없이 보인다.
- 로고 둘레에 심볼 높이의 1/4 이상 여백을 둔다. 늘리거나 기울이거나 색을 바꾸지 않는다.

## 색

| 이름 | 값 | 쓰임 |
|---|---|---|
| Harness Orange | `#F25C1F` | 노드, 강조, 링크 강조 |
| Ink | `#1B2333` | 밝은 배경의 선과 글자 |
| Snow | `#F3F5F8` | 어두운 배경의 선과 글자 |
| Night | `#0F141C` | 어두운 배경 |

주황은 강조에만 쓰고, 본문 글자색으로 쓰지 않는다.

## 글꼴

- 코드, 명령, 워드마크: JetBrains Mono
- 본문, 제목: Inter
