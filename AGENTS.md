# mshr 저장소 작업 규칙

## 변경할 위치

- 그래프의 실행·배정·편집·대기 규칙은 `packages/core/src`에서 바꾼다. `packages/cli/src`는 인자와 파일을 읽고 Core의 결과에 따라 워커를 띄우거나 터미널에 알린다. MCP, 지도 UI, 플러그인에서 같은 규칙을 다시 구현하지 않는다.
- 그래프 파일에 쓸 수 있는 필드와 값의 모양은 `core/graph-schema.ts`의 표에만 더한다. `msh plan`이 아는 필드와 편집기 자동완성(`docs/graph.schema.json`)이 여기서 나온다. 값을 검사하는 규칙(`graph.ts`)을 바꾸면 이 표도 맞추고(`graph-schema.test.ts`가 둘을 견준다) `pnpm bundle`로 파일을 갱신한다.
- 여러 일에 걸쳐 남는 것(프로젝트, 앱에서 맡긴 작업과 그 worktree, 예약, 스킬의 자리)은 `packages/project/src`에서 바꾼다. 의존은 `@mshr/project` → `@mshr/core` 한 방향이다. 그래프 코어가 위층에 물어야 하는 것은 `core/upper.ts`에만 더한다. 일이 어느 프로젝트의 것인지는 `projects.ts`의 `projectFinder`로만 묻는다. 예약의 다음 때와, 지금 맡겨도 되는지는 `schedules.ts`의 `dueAt`과 `takeTurn`으로만 정한다. 컨텍스트의 노트가 아직 반영하지 않은 코드의 것인지는 `unapplied.ts`의 `unappliedIn`으로만 판단한다. 에이전트가 연결된 도구(MCP)를 써도 되는지 묻고 답하고 기억하는 것은 `tool-use.ts`에서만 한다. 답하는 CLI 명령을 만들거나, 허락한 목록을 에이전트에게 열어 주는 폴더에 두거나, 에이전트의 설정 파일에 쓰지 않는다.
- 사용자가 고르는 설정은 `packages/settings/src/settings.ts`의 표에만 더한다. 기본값, 파일, 전역과 프로젝트 가운데 이기는 값도 여기서만 정하고, 다른 곳에서 설정을 파일에 쓰거나 두 값을 합치지 않는다. 이 패키지는 프로젝트를 모르고 폴더만 받는다. 쓰던 글이나 마지막에 고른 것은 설정이 아니다.
- 지도 화면은 `packages/ui`가 맡는다. 브라우저 코드는 `app/`, HTML에 싣는 함수와 화면 주소는 `src/page.ts`, MCP 서버와 주고받는 도구 이름과 결과 모양은 `src/contract.ts` 한 곳에 둔다. `packages/cli/src/mcp.ts`는 이것을 가져다 쓰고 따로 정의하지 않는다.
- 데스크톱 앱은 `packages/desktop`이 맡는다. Rust(`src/`)는 그리기와 입력만 하고, 무엇을 보일지는 창과 따로 도는 Node 프로그램(백본) `bridge/`가 `packages/ui/app`의 함수로 정한다. 배치·문구·상태 규칙을 Rust에 다시 쓰지 않는다. 창에 보내는 모양을 바꾸면 같은 기능의 `src/features/<기능>/wire.rs`도 함께 바꾼다. `bridge/`는 `lib/` → `entities/` → `backbone.ts` → `here.ts`·`app.ts` → `features/` → `desk.ts` → `main.ts` 순서로만 알고, 기능은 다른 기능을 부르지 않는다. 창이 없어도 할 일(예약 맡기기, 끝난 일 반영, 알릴 일 찾기)은 창마다 만드는 `…Feature`가 아니라 `Backbone`만 받는 함수로 쓰고 `main.ts`에서 잇는다. 창과 백본은 README의 "창과 백본의 규격"으로만 말한다. 새 기능의 상태·명령·보내는 것은 `features/<기능>/index.ts`에 모으고, 두 기능이 같은 것을 물으면 답을 `entities/`에 하나만 둔다. `src/`도 같은 이름의 기능으로 나눈다. 기능의 상태는 `features/<기능>/mod.rs`의 `State`에 칸을 숨겨 두고, 다른 기능에는 메서드로만 내보인다. 뜬 화면은 `src/screen.rs`만 안다. 화면에 새 글을 넣을 때는 영어 문장을 `say`(Rust는 `say!`)로 감싸고 언어 파일마다 번역을 넣는다. `packages/ui/app`의 글은 `packages/ui/words/`, 앱에만 있는 글은 `packages/desktop/words/`에 둔다.
- 언제 그래프를 쓰고 언제 직접 하는지는 `skills/run-task-graph/SKILL.md`의 첫머리("Otherwise do the work directly." 앞까지)에만 적는다. 앱이 리드에게 하는 말은 이 글을 그대로 옮긴다(`desktop/bridge/entities/lead/prompts.ts`의 `WORTH_A_GRAPH`). 앱에 다른 기준을 따로 쓰지 않는다.
- 두 모듈이 서로 부르게 만들지 않는다(`core/src/modules.test.ts`가 확인한다). 필요해지면 양쪽이 함께 쓰는 것을 맡을 모듈로 옮기고, 검사에 예외를 더하지 않는다.
- 계획과 워커 소유권은 `lifecycle.ts`, 편집 후 재실행과 배정 해제 알림 대상은 `graph-edits.ts`, 대기 종료 사유는 `wait.ts`가 결정한다. CLI에서 그래프 잠금을 잡거나 `events.jsonl`에 직접 쓰지 않는다.
- 사용자 승인의 물음과 답은 `approval.ts`가 맡고, 유효한 물음은 `deriveState`의 `asks`로만 판단한다. 승인을 노드 캐시에 저장하지 않는다. 어떤 명령이 승인받은 일이라 한 번만 성공해야 하는지는 `approval-scope.ts`의 `approvalsFor`로만 정한다. 통과한 검사나 리뷰가 지금 파일에도 맞는지는 `outdated.ts`의 `outdatedBefore`로, 승인 하나가 어느 파일의 어떤 내용까지인지는 `approval-files.ts`로만 판단한다.
- 노드의 산출물이 바뀌었는지는 `cache-reuse.ts`의 `outputsNow`로만 본다. 아래 노드가 고친 것을 `later-edits.ts`가 되돌려 준다. 노드를 시작하거나 끝내는 기록을 새로 만들면 `noteBefore`와 `rewroteField`를 함께 부른다.
- 사용자가 화면에서 직접 한 답은 `user-reply.ts`의 `replyAsUser`로만 기록한다. `via`를 남기는 CLI 명령을 만들지 않는다: 에이전트가 사용자인 것처럼 기록하게 된다.
- 스킬이 어디에 있고 누구에게 보이는지는 `project/skill-places.ts`, 사용자의 스킬 폴더를 바꾸는 일은 `project/skill-moves.ts`, 작업에 건네는 일은 `core/skills.ts`의 `handOutSkills`가 맡는다. 사용자의 폴더는 사용자가 본 그대로일 때만 바꾸고, 밀려난 것은 지우지 않고 백업 폴더로 옮긴다. 플러그인을 대신 등록하거나 그 안의 훅·명령·MCP 서버를 실행하지 않는다.
- 배정 전이는 `assign.ts`, 멤버 세션은 `session.ts`가 관리한다. 완료·실패는 현재 배정 토큰 또는 검토한 작업의 `--takeover --plan <id>`로만 처리한다. 토큰을 상태·지도 출력에 노출하지 않는다.
- 그래프 변경은 `events.jsonl`을 기준으로 확정한다. `graph.json` 갱신 실패 때문에 이미 기록한 연산을 다시 실행하지 않는다.
- 계획 식별에는 `plan.ts`의 `currentPlan`이 반환한 ID를 쓴다. 질문은 `questionId`로 구분한다. 워커 파일과 OS 조회는 `worker-file.ts`와 `worker-owner.ts`가 맡는다.
- 그래프 버전은 계획 교체 후에도 이어진다. 지도는 `deriveState`가 받아들인 전이 중 최신 계획의 것만 표시한다. 그래프 잠금과 본 트리 잠금이 모두 필요하면 그래프 잠금을 먼저 잡는다.

모듈별 책임과 불변식은 [설계 문서](docs/design.md)를 따른다. 책임이나 보장하는 동작이 바뀌면 해당 표와 설명도 갱신한다.

외부 사용자가 읽는 문서는 영어(`X.md`)와 한국어(`X.ko.md`)가 짝이고 내용이 같다: `README`, `docs/README`, `docs/graph-file`, `docs/plugins`, `examples/README`. 예시는 `examples/X`(영어)와 `examples/X-ko`(한국어)가 짝이다. 한쪽을 고치면 다른 쪽도 함께 맞춘다. `docs/how-it-works.md`는 `docs/design.md`의 짧은 영어판이다. 설계를 바꿔 이 요약과 달라지면 함께 고친다. 나머지 관리자용 문서는 한국어로만 둔다.

## 빌드와 검증

- Node.js 24 이상과 루트 `package.json`의 pnpm 버전을 사용한다. 의존성은 `pnpm install --frozen-lockfile`로 설치한다.
- 플러그인 번들·스킬·에이전트 정의는 생성물이다. CLI와 의존 패키지, `skills/`, 커넥터의 `plugin.agents()`를 수정한 뒤 `pnpm bundle`로 `plugin/`과 `plugin-antigravity/`를 갱신한다. `lib/THIRD-PARTY-NOTICES.txt`도 번들러가 실제로 묶인 패키지에서 만든다(`scripts/notices.mjs`). 번들러는 플러그인 매니페스트 버전도 `packages/cli/package.json`에 맞춘다.
- 루트에서 `pnpm verify`와 `pnpm typecheck`를 실행한다. `verify`는 빌드, 타입 검사, 플러그인 갱신, 테스트 순으로 실행한다. 바뀐 생성물도 커밋한다. CI의 `pnpm test`는 번들을 갱신하지 않고 소스와 일치하는지 검사한다.
- 지도 화면의 배치·스크롤·포커스는 `packages/ui/src/view.browser.test.ts`가 실제 브라우저에서 검증한다. CI는 현재 Playwright 버전에 맞는 Chromium을 설치한다. 로컬에서는 설치된 Chrome도 쓸 수 있다.
- 데스크톱 앱의 Rust 쪽은 `pnpm verify`가 보지 않는다. `packages/desktop/src`나 `words/`, `*.fixture.json`을 고치면 `packages/desktop`에서 `cargo test`를 돌린다. CI는 Ubuntu에서만 돌린다.
- 루트의 `mshr.yaml`은 같은 검사를 msh로 돌린다(`msh plan && msh run && msh wait`). Rust 쪽도 돌리지만, `cargo`나 Linux의 화면 라이브러리가 없으면 그 노드만 `skipped`로 남는다. 노드의 `inputs`에 없는 파일은 고쳐도 다시 검사하지 않으므로, 빌드나 테스트가 읽는 파일을 새 자리에 두면 `inputs`에도 더한다(`core/src/self-check.test.ts`가 확인한다).
- 그래프 규칙은 Core 테스트에서 검증한다. CLI 동작이 바뀌면 임시 프로젝트에서 빌드된 `packages/cli/dist/index.js`와 `plugin/lib/msh.mjs`를 같은 인자로 실행해 비교한다.
