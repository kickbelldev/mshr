# mshr 설계

작성: 2026-11-26 · 갱신: 2026-12-16 · 상태: 0.x (아래 "범위"에 구현된 것과 나중 것을 정리)

mshr는 기존 AI 에이전트(Claude Code, Codex, Cursor, Gemini CLI 등)가 가져다 쓰는 **작업 그래프 런타임**이다. 에이전트 자체가 아니라, 에이전트가 셸에서 부르는 CLI(`msh`)와 그 사용법을 알려주는 스킬로 제공한다. MCP 서버도 CLI에 포함되며 같은 엔진을 사용한다.

## 왜 만드나

에이전트용 작업 그래프 도구는 이미 여럿 있지만 대부분 할 일 목록(트래커)이다. 에이전트가 작업을 하나씩 꺼내 직접 실행하고 상태만 기록한다. mshr는 그래프를 **직접 실행**하는 쪽을 맡는다.

| 원칙 | 의미 |
|---|---|
| 노드 단위 즉시 실행 | 준비된 노드는 레이어(단계) 대기 없이 바로 병렬 실행한다. |
| 결정적 작업은 런타임이 | 셸, 테스트, 빌드처럼 판단이 필요 없는 작업은 런타임이 실행하고, 판단이 필요한 노드만 에이전트에게 넘긴다. |
| 결과 기반 캐시 | 상위 노드 출력이 같으면 하위 노드 재실행을 생략한다 (early cutoff). |
| 수정 연산으로 재계획 | 그래프 전체를 다시 쓰지 않고 노드 추가, 삭제, 연결 변경 연산만 적용한다. |
| 요약만 반환 | 에이전트에게는 짧은 요약만 돌려주고, 원문 로그는 필요할 때만 조회한다. |
| 에이전트 비종속 | 특정 에이전트나 모델 API에 묶이지 않는다. 런타임이 LLM API를 직접 부르지 않는다(기본 `host` 모드는 호출한 에이전트에게 넘기고, 헤드리스 러너도 외부 에이전트 CLI를 실행한다). |

## 설계 원칙

같은 그래프 기록과 요청에는 어느 클라이언트에서든 같은 실행·배정 결과가 나와야 한다. 그래프 상태를 보고 무엇을 허용하거나 계속할지 정하는 규칙은 `@mshr/core`에 둔다. CLI는 인자·파일을 해석하고 Core가 반환한 결과를 터미널, JSON, MCP에 전달한다. 지도와 플러그인은 Core가 계산한 상태를 표시한다.

코어는 둘이다. `@mshr/core`는 그래프 하나를 끝까지 돌리고, 그 그래프가 끝나면 할 일도 끝난다. 여러 일에 걸쳐 남는 것(프로젝트, 맡긴 작업과 그 worktree, 예약, 스킬의 자리)은 `@mshr/project`가 맡는다. 앱과 `msh`는 둘을 함께 쓴다.

- 의존은 `@mshr/project` → `@mshr/core` 한 방향이다. 그래프 코어는 프로젝트가 있는지 모른다.
- 그래프 코어가 스스로 답할 수 없는 것은 `core/upper.ts`의 `UpperLayer`로 묻는다: `.mshr/` 밖에 기록을 두는 그래프의 자리, 같은 폴더에서 일하는 그런 그래프의 목록, 이름으로 적은 스킬의 폴더, 연결된 도구를 써도 되는지 사용자의 답을 기다리는 에이전트. 물을 것이 늘면 여기에 더하고, 프로젝트의 개념을 코어로 가져오지 않는다.
- 답은 `@mshr/project`를 불러오는 것만으로 등록된다. `@mshr/core`만 쓰면 저장소의 `.mshr/`에 있는 그래프는 그대로 돌고, `@<작업 id>`와 노드의 `skills`는 찾지 못한다.

| 요청 | Core가 결정하는 것 | 호출자가 하는 일 |
|---|---|---|
| 계획 등록과 실행 | 계획 검증, 교체 허용 여부, 워커가 이어갈 계획과 소유권 | 파일 읽기, 워커 프로세스 시작 |
| 편집·팀·예산 변경 | 변경 기록, 해제된 배정, 재실행할 계획 | 명령을 연산으로 변환, 해당 세션에 알림 |
| 편집 미리보기 | 실제 편집과 같은 검증, 강제 실행·재평가·삭제·배정 해제 대상 | 연산을 전달하고 현재 판에서의 예측을 표시 |
| 인계와 캐시 진단 | 현재 계획의 결과, 담당자·차단 원인·후속 행동, 입력 범위와 산출물 변경 | 사람이 읽을 출력 또는 JSON 선택 |
| 질문과 완료·실패 | 질문의 유효성, 배정 토큰과 인계 권한, 결과 수락 여부 | 입력 파일 읽기 전 Core에 사전 확인 요청, 결과 전달 |
| 대기와 조회 | 실패·예산·조직 신호의 우선순위, 대기 종료 사유, 지도에 표시할 전이 | 터미널 동기화, 대기 간격과 출력 형식 선택 |

편집 전 상태를 읽고 변경을 기록한 뒤 재실행 대상을 정하는 과정은 Core가 한 그래프 잠금 안에서 끝낸다. 호출자는 반환된 계획 ID를 그대로 전달한다. 워커가 늦게 시작하면 Core가 소유권을 얻을 때 계획 ID를 다시 확인한다.

워커를 띄울지는 `lifecycle.ts`의 `requestWorker`가 정한다. 죽은 워커가 돌리다 만 노드도 이때 바로 대기시켜서, 새 워커가 소유권을 얻기 전의 `msh wait`가 할 일이 없다고 보지 않는다.

새 규칙은 Core API만으로 허용·거절 조건을 시험한다. 계획 교체나 배정 변경을 다룰 때는 같은 노드 ID를 다시 쓴 경우도 포함한다. CLI와 번들에서는 같은 요청의 종료 코드와 JSON, 지도와 상태 조회가 일치하는지 확인한다.

### 읽기 전용 조회

- `core/resume.ts`는 `mapSnapshot`이 한 번 재생한 현재 계획의 상태와 구간을 읽는다. `runOutcome`으로 완료 여부를, `blockingPaths`로 필수 실패의 영향을 계산한다. `next`에 제시하는 명령은 프로젝트와 그래프를 고정하고 상태 변경 여부를 표시한다. 배정 토큰, 프롬프트, 결과 본문을 옮기지 않는다.
- `core/doctor.ts`는 현재 그래프의 입력을 실제 캐시와 같은 `inputPaths`로 펼친다. Git이 보고한 스테이징·미스테이징·추적 전 파일을 대조한다. 삭제된 파일은 별도로 표시하고 Git 조회가 실패하면 입력·산출물 점검만 한다. 전체 입력에서 빠진 파일은 참고 정보다. 어떤 노드가 그 파일을 읽어야 하는지는 자동으로 알 수 없다.
- `core/graph-edits.ts`의 `previewEdits`는 `patch.ts`의 `preparePatch`가 돌려준 이벤트를 메모리에서만 재생한다. `impact --rerun`과 `patch --dry-run`은 조회 당시의 판을 보여 준다. 실제 적용은 최신 상태에서 다시 검증한다. 강제 실행과 하위 재평가를 구분하고, 지도는 같은 `descendants`로 하위 범위를 표시한다.
- 이 조회는 실행 기록, 대기 커서, 최근 프로젝트를 갱신하지 않는다.

## 1. 그래프 파일

기본 파일은 `mshr.yaml`. 같은 구조의 JSON도 받는다(에이전트가 생성하기 쉬움).

```yaml
version: 1
nodes:
  install:
    run: pnpm install --frozen-lockfile  # 설치 폴더가 지워져도 복원하도록 매번 확인
  test:
    run: pnpm test
    needs: [install]
    inputs: ["src/**", "test/**", package.json, pnpm-lock.yaml]
    optional: true
  lint:
    run: pnpm lint
    needs: [install]
    optional: true
  review:
    agent: 테스트와 린트 결과를 보고 실패 원인을 정리해라
    needs: [test, lint]
```

### 노드 필드

| 필드 | 설명 |
|---|---|
| `run` | 셸 명령. 있으면 run 노드. 런타임이 실행한다. |
| `agent` | 에이전트에게 줄 지시문. 있으면 agent 노드. `run`과 동시에 쓸 수 없다. |
| `approve` | 사용자에게 물을 말. 있으면 승인 노드. 사용자가 답할 때까지 아래 노드가 기다린다. 2절 사용자 승인 참고. |
| `options`, `recommend` | 승인 노드에서 사용자가 고를 안(목록, 또는 값 → 보일 글의 맵, 2~6개)과 추천하는 것. 고른 값이 노드의 `result`가 된다. 2절 사용자 승인 참고. |
| `needs` | 의존 노드 id 목록. 모두 성공해야 준비 상태가 된다. |
| `inputs` | 캐시 키에 들어갈 파일 glob 목록. run 노드는 이것을 선언해야(빈 목록 포함) 캐시된다. 선언이 없으면 무엇이 바뀌었는지 알 수 없으므로 항상 실행한다. 승인받은 일은 예외다(아래 "사용자 승인"). |
| `cwd`, `env` | 일반 run은 부모의 MSHR_ROOT·MSHR_GRAPH·MSHR_DIR을 제거한 뒤 명시한 env, 실행별 MSHR_NODE·MSHR_RESULT·MSHR_UPSTREAM 순으로 적용한다. 헤드리스 에이전트는 그래프 환경을 유지한다. 이 변경 전의 run 캐시는 runEnv로 구별한다. |
| `timeout` | run 노드 제한 시간(초). |
| `fingerprint` | 출력 해시 방식. `log`(기본): 종료 코드 + 전체 출력. `exit`: 종료 코드만. 실행 시간이 찍히는 테스트처럼 출력이 매번 달라지는 명령용. 출력을 읽는 하위 agent 노드 앞에서는 쓰지 않는다(`msh plan`이 경고한다). |
| `envInputs` | 결과에 영향을 주는 바깥 환경 변수의 이름 목록. 아래 5절 캐시 참고. |
| `outputs` | 노드가 만드는 파일 glob. 아래 5절 캐시 참고. |

그 밖의 필드(`title`, `retries`, `fixes`, `optional`, `each`, `vars`, `result`, `when`, `planner`, `runner`, `model`, `web`, `maxAge`, `team`, `role`, `review`, `report`)는 [그래프 파일 문서](graph-file.ko.md)의 노드 필드 표에 있다.

노드 id는 `[a-z0-9][a-z0-9_-]*`(`each.from` 템플릿 노드는 `[a-z0-9{][a-z0-9_{}-]*`이며 `{이름}`을 포함한다). 그래프는 사이클이 없어야 한다.

노드가 실패하면 하위 노드는 막힌 상태로 남고(`optional` 노드는 막지 않는다), `msh wait`가 에이전트를 깨운다. 에이전트는 수정 연산으로 그래프를 고친다(예: 수정 노드를 추가하고 재실행). `retries`는 이벤트 로그에서 해당 노드의 연속 실패를 세므로 워커를 다시 띄워도 한도가 유지된다. 실행 중 중단되거나 폐기된 시도는 세지 않으며, 새 계획, 전체 `reset`, 해당 노드를 초기화하는 `patch`에서 다시 센다. 검사 노드의 `fixes`는 실패를 위쪽 노드로 돌려보낸다. 수정 회차는 돌려보내기가 만든 `patch.reset`을 지나서도 누적되며, 새 계획이나 검사의 실패 외 종료에서 다시 센다.

분기는 처음(v0)에는 없었고 지금은 데이터로 한다: 노드가 구조화된 결과(`result`)를 남기면, 아래 노드는 `when`으로 그 값에 따라 돌거나 건너뛰고(`skipped`), `each: { from }`은 결과 목록의 항목마다 노드를 펼치며, `planner` 노드는 결과로 그래프 수정안을 낸다. 자유로운 if/else 문법은 두지 않는다. `result`를 JSON Schema로 적으면 결과를 받기 전에 맞춰 보고, 그 결과를 읽는 `each`와 `when`도 계획할 때 맞춰 본다. 맞지 않는 결과는 그 결과를 낸 쪽이 고친다: `msh done`은 배정을 둔 채 거절하고, 헤드리스 에이전트는 무엇이 틀렸는지 받아 한 번 더 한다(`retries`를 적었으면 그 횟수). 앞 노드의 탓이 아니므로 `fixes`가 있어도 돌려보내지 않고, 수정 회차로 세지 않는다(finish의 `unfitResult`).

나누는 단위는 **따로 확인하고, 틀리면 그것만 다시 시킬 수 있는 결과물 하나**다. `msh plan`의 나누기 안내(`graph.ts`의 `planWarnings`)는 이 기준만 본다: 따로 확인되는 부분을 함께 맡은 agent 노드, 여럿을 혼자 확인하는 검사, 실패하면 되돌릴 곳(`fixes`)이 없는 검사, 서로 다른 항목 뒤에서 똑같이 도는 검사. 그리고 agent 노드가 모두 한 줄로 이어지면 하나로 합치라고 한다. 작업자마다 새로 시작하고 다시 읽으므로, 함께 돌 것이 없는 그래프는 하나로 맡긴 것보다 느리다. 사이에 승인이 있거나 모델이나 팀이 다르면 묻지 않는다. 지시문의 길이나 파일 수로는 나누라고 하지 않는다. 근거는 [나누기 실험](dogfood-splitting.md)에 있다.

계획을 등록할 때 모르는 필드는 그래프 맨 위부터 팀, 러너, 노드와 그 안의 `when`, `each`까지 경고한다(`graph.ts`의 `unknownFields`, 아는 이름은 `graph-schema.ts`의 표). `msh plan --strict`는 이를 오류로 처리하며 기존 계획을 보존한다. 엔진이 그래프에 적어 두는 `templates`와 `planned`는 파일에 있으면 늘 거절한다. 커스텀 러너에는 비어 있지 않은 명령이 필요하고, 동시 실행 상한 `max`는 양의 정수만 허용한다.

## 2. 노드 상태

- 동적 목록의 각 항목은 서로 다른 ID를 가져야 한다. 정규화한 ID가 겹치면 `patch.ts`가 두 항목의 위치를 알려주고 확장 전체를 거부한다. `reshape.ts`는 일반 노드와 같은 의존성 판정을 사용하므로 선택 검사의 실패는 허용하고, 목록 자체가 없으면 오류로 처리한다.
- `assign.ts`는 실패한 선택 노드를 인계할 때 이미 그 결과를 읽은 하위 노드들을 claim 이벤트의 reset에 함께 기록한다. `state.ts`는 그래프 판을 올리고 이전 배정을 무효화한다. 실행 중인 작업은 끝난 뒤 재평가한다. 무관한 분기는 유지한다.
- `patch.ts`는 편집 전후의 유효 러너를 비교한다. 실행 방식이 달라진 미완료 작업은 pending부터 다시 평가한다. 팀 병합으로 유지하는 배정은 예외다.
- `msh wait`는 넘길 agent 노드를 실패·예산·새 승인 물음보다 먼저 알린다. 이때 커서를 아직 알리지 않은 가장 이른 이벤트에 두어 다음 wait가 알린다.
- 리드가 준비된 노드를 남기고 서브에이전트에게 넘겼으면 자리가 다 찬 것으로 보고, 그때 쥔 배정이 하나라도 끝날 때까지 남은 노드로 깨우지 않는다(`client.ts`의 `clientSlotsFull`). 남은 노드는 결과의 `waitingForSlot`에 싣는다. 사용자의 답을 기다리느라 멈춘 에이전트는 `askingToUse`에 싣는다. 리드가 멈춘 것으로 보고 끝내거나 다시 맡기지 않게 하려는 것이고, 이것만으로 깨우지는 않는다. 실패와 예산 등 다른 사유는 그대로 알린다.
- `wait.ts`의 runOutcome은 알림 커서와 별도로 그래프 전체를 판정한다. `msh run --foreground --strict`의 종료 코드는 done 0, failed 1, incomplete 3이다.
- 기록과 `worker.pid`·`members.json`을 함께 보고 판단하는 조회(`pollWait`, `resumeGraph`, `msh org`)는 `Store.observe`로 읽는다. 파일을 고치는 쪽은 기록을 먼저 남기므로, 읽는 동안 기록이 늘지 않았으면 같은 시점의 모습이다. 잠금은 잡지 않는다.
- `exec.ts`는 제한 시간이 지나면 SIGTERM을 보내고 500ms 후에도 종료되지 않으면 SIGKILL을 보낸다. POSIX에서는 프로세스 그룹, Windows에서는 직접 실행한 프로세스가 대상이다.
- `summary-limit.ts`는 UTF-16 기준으로 요약은 4,096, 지도 요약은 1,024, 에이전트에 전달하는 상위 요약은 합계 16,384 코드 단위까지 앞뒤를 남긴다. JSON 결과와 원문 로그는 별도로 보존한다. 건너뛴 노드는 같은 ID의 과거 로그를 전달하지 않는다.
- MCP 지도는 갱신 실패 시 마지막 화면을 유지하고 실시간 표시를 끈다. 마지막 성공 시각과 재시도 안내를 표시하며 성공하면 원래 상태로 돌아간다. 타임라인 항목은 키보드로 선택할 수 있다.
- MCP Apps 화면은 앱이 알려 주는 자리에 따라 다르게 뜬다(`ui/app/bridge.ts`의 `inChat`, `screen.tsx`). 채팅 안(`displayMode: inline`)에서는 몇 개가 끝났는지, 답할 것, 도는 작업과 실패한 작업, 마지막 결과만 짧게 보인다(`card.tsx`). 작업이나 펼치기 버튼을 누르면 패널로 옮겨 지도를 열고, 옮길 수 없는 앱에서는 채팅 안에서 펼친다. 옆 패널과 전체 화면(`fullscreen`)에서는 작업 목록과 지도를 오간다. 사용자가 사이드바나 메뉴에서 직접 열면 목록부터, 에이전트가 프로젝트를 정해 열면 그 지도부터 보인다. 채팅으로 돌아온 화면은 패널에서 무엇을 보았든 그 대화가 띄운 실행을 보이고, 답을 그 대화의 리드에게 알리는 것도 그 실행뿐이다. 에이전트가 `mshr_map`을 부르면 누르지 않아도 옆 패널에 열리도록 화면과 함께 `MAP_VIEW_META`(`ui/src/page.ts`)를 내린다. 화면이 스스로 옮겨 달라고 하는 것은 방금 누른 것이 없으면 앱이 거절한다. 리드는 그래프를 시작할 때 한 번만 부른다: 다시 부르면 앱이 열린 지도를 새것으로 바꿔 보던 자리를 잃는다.
- 작업 목록(`ui/app/runs.tsx`)은 최근에 msh를 쓴 프로젝트의 모든 그래프에서 계획 하나를 실행 하나로 보고 최근에 바뀐 것부터 60개까지 보인다. 실행의 상태와 설명 한 줄은 `core/run-state.ts`가 지도와 같은 재생 결과에서 정하고, `core/runs.ts`의 `runsOf`가 목록으로 만든다. 아무 작업도 하지 않고 바뀐 계획은 뺀다. 이름은 그래프의 `title`, 그래프 이름, 프로젝트 폴더 순이다. 끝나지 않았는데 하루 넘게 기록이 없는 실행은 도는 것처럼 보이지 않게 따로 모은다. 지난 계획은 `pastMap`으로 그때 모습 그대로 열고, 답할 수 없다. `msh map --serve`와 파일로 연 지도는 그래프 하나만 보므로 목록이 없다.
- MCP와 HTML 지도는 같은 화면을 쓴다. 처음 열 때 900px 미만은 실행 개요, 그 이상은 그래프를 표시한다. 개요·그래프·타임라인은 선택과 강조를 공유한다. 강조는 그래프와 타임라인 위의 단계별 개수(실행 중, 실패 등)나 그래프 수정 목록에서 고르고, 해당하지 않는 작업을 흐리게 한다. 같은 계획의 갱신은 현재 보기와 선택을 유지한다. 그래프는 탭을 옮겨도 검색어와 탐색 위치를 보존하며 다른 노드를 선택하면 해당 위치로 이동한다. 좁은 창은 선택 요약과 상세 대화상자를, 넓은 창은 옆 패널을 쓴다. 생김새는 데스크톱 앱과 같다. 화면은 바탕 한 장을 여백으로 나누고, 테두리와 그림자는 떠 있는 것(답할 물음, 상세, 하단 요약, 대화상자)에만 쓴다. 그래프의 카드는 크기로 상태를 말한다: 끝났거나 아직 차례가 아니면 제목 한 줄이고, 도는 것, 답할 것, 실패한 것만 커져서 걸린 시간이나 까닭을 한 줄 더 적는다. 끝난 작업의 시간과 맡은 쪽은 상세, 툴팁, 타임라인에 있다. 상태는 작은 그림으로 보이고(`icons.tsx`의 `StatusMark`), 사람이 손써야 하는 상태(답, 승인, 실패)만 꽉 찬 그림을 쓴다. 주황은 사용자가 답할 것에만 쓴다. 카드의 크기(`size.ts`의 `cardSize`), 배치와 선(`layout.ts`), 선의 상태(`graph.tsx`의 `toneTo`)는 데스크톱 앱도 같은 코드를 쓰고, 색과 그림은 `packages/desktop/src/lib`의 `theme.rs`, `parts.rs`와 같은 값을 따로 적는다. 답장 칸이 보이는 동안에는 할 일 줄에 같은 물음을 다시 적지 않는다. 색은 작업 상태에 쓰고, 작업 종류는 회색 아이콘으로 구분한다(에이전트는 로봇, 태스크는 터미널, 승인은 사람). 실행하는 쪽을 알면 로봇 대신 브랜드 색 로고를 쓴다. 근거는 claim에 기록된 클라이언트(`MapSegment.client`)와 헤드리스 러너 이름뿐이고, 로고는 `ui/app/providers.ts`에 둔다. 로고가 말해 주는 이름은 적지 않고, 모르는 이름과 멤버 이름은 글자로 남긴다. 종류와 이름은 상세와 툴팁에 있다.
- 그래프는 노드가 많거나 실행 중에 늘어나도 읽히게 그린다. `ui/app/groups.ts`가 같은 곳에서 갈라져 같은 곳으로 모이는 같은 모양의 갈래(3개부터, 한 단계짜리 에이전트·승인 작업은 4개부터)를 표 한 칸으로 묶는다. 근거는 그래프 모양뿐이다. 바깥 의존이나 단계가 하나라도 다른 갈래는 묶지 않으므로 묶음이 의존 관계를 숨기지 않는다. 갈래가 10개를 넘으면 다 끝난 갈래를 접고, 접힌 작업을 선택하면 그 줄을 보여 준다. 칸 크기는 `size.ts`, 배치는 `layout.ts`가 정한다. 처음에는 제목이 읽히는 배율(90%)까지만 줄여 열고, Fit을 누르면 전체 폭이 보일 때까지 줄인다. 처음 열 때는 제자리에 바로 그리고, 실행 중에 배치가 바뀌면 칸과 선이 보이던 자리에서 새 자리로 움직이고, 추가된 작업은 서서히 나타나며 삭제된 작업은 흐려지며 사라진다. 상태가 바뀐 작업은 그 상태의 색으로 한 번 반짝인다. 움직임 줄이기 설정을 켰거나 아주 큰 그래프면 바로 바꾼다(`motion.ts`). 의존 하나는 선 하나로 그리고, 칸에 드나드는 자리를 따로 두어 합치지 않는다. 선은 층 사이를 S자로 한 번에 흐르고, 멀리 옆으로 가더라도 층 사이에 자리가 있는 만큼 둥글게 돈다. 작업은 의존보다 뒤이면서 결과를 쓰는 작업에 가까운 층에 놓아 긴 선을 줄인다. 칸 순서는 계획에 적힌 순서를 출발점으로 삼되 다른 출발점에서 선이 덜 엇갈리면 그쪽을 쓰고, 작업이 추가돼 배치가 바뀌면 보고 있던 칸이 화면의 같은 자리에 오게 스크롤을 맞춘다. 도는 그래프에서는 마지막 수정으로 추가된 작업에 `new`를 붙인다. 경로 강조(Focus path)는 선택한 노드의 선행 및 후속 경로를 따른다. 좁은 화면에서는 읽을 수 있는 배율을 유지하며 미니맵이나 끌기로 이동한다.
- 에이전트끼리 오간 질문과 답은 `core/messages.ts`가 `MapData.messages`로 모은다. 묻고 답한 쪽(리드, 사용자, 에이전트가 쥔 작업), 지금 누가 답할 차례인지(`talk.ts`의 `waitsOn`), 어느 작업이 그 답을 기다리는지를 싣고 배정 토큰은 싣지 않는다. 화면은 이것만 읽는다. 넓은 창은 상세를 열지 않은 동안 보기 옆에 일하는 에이전트와 대화를 두고, 좁은 창은 개요 위에 대화를 둔다. 답을 기다리는 작업은 모든 보기에서 기다리는 색으로 보인다. 사용자에게 온 질문은 할 일 줄 맨 앞에 보인다. 답할 수 있는 화면(MCP 앱, `msh map --serve`)은 `For you`에 질문과 승인 물음을 답장 칸과 함께 모으고, 파일로 연 지도는 리드에게 답하라고 알린다. 질문 옆에는 에이전트가 적은 상황과 선택지를 바로 보이고, 맡은 작업·앞 작업의 결과·최근 대화는 접어 둔다(에이전트가 상황을 적지 않았으면 펼친다). 바꾼 파일은 보이지 않는다. 서브에이전트는 본 트리를 함께 쓰므로 누가 바꿨는지 구분할 수 없다.
- 에이전트와 사용자가 쓴 글(질문, 상황, 선택지, 답, 대화, 에이전트·승인 작업의 설명과 요약)은 마크다운 서식으로 보인다. 명령과 그 출력, 결과 JSON은 글자 그대로 두고, 한 줄 미리보기는 서식을 뺀다. 해석은 `ui/src/markdown.ts` 한 곳에서 한다. 문법은 GFM이고, 경로나 범위 표시(`__tests__`, `10~20개`)를 서식으로 읽지 않으며 한글 조사가 바로 붙어도 강조가 닫힌다. 화면은 해석한 토큰을 요소로 옮기기만 하고 HTML을 넣지 않으므로 글에 든 태그는 글자로 보인다. 서식이 끊기지 않게 이런 글은 줄 수로 자르지 않고 4096자까지 싣는다.
- 글에 든 이 컴퓨터의 그림은 화면이 `MAP_IMAGE_TOOL`로 따로 읽는다. 서버(`cli/map-image.ts`)는 그 그래프의 글이 실제로 가리키는 파일만, 내용이 그림일 때만, 5MB까지 내준다. 파일로 만든 지도에는 그림을 함께 싣는다. 인터넷의 그림은 받지 않고 링크로 보인다. 그림은 복사해 두지 않으므로 원본을 지우거나 바꾸면 화면에서도 사라지거나 바뀐다.
- `core/phase.ts`의 `blockingPaths`는 차단된 노드에서 원인이 된 필수 실패를 찾는다. 지도에서 실패의 영향과 차단 원인을 서로 이동할 수 있다. 선택적 실패는 경고로 구분한다.


```
pending → ready → running → succeeded
                          ↘ failed
       (agent 노드) ready → claimed → succeeded / failed
       (승인 노드)  ready → succeeded / failed (사용자의 답)
상위가 실패하면: blocked
캐시 적중: cached (succeeded와 같이 취급)
when이 거짓이거나 모든 상위가 skipped면: skipped (아래에는 성공과 같이 취급)
```

상태를 읽는 규칙은 `core/node-state.ts`에 하나씩만 있다. 이벤트를 재생해 상태를 만드는 일은 `core/state.ts`가 한다. `isDepSatisfied`는 아래 노드가 그 상위를 다 기다린 것으로 보는지(`succeeded`·`cached`·`skipped`, 또는 `optional` 노드의 실패)를 정하고, 실행 판단(`launchable`)과 `msh why`의 기다리는 노드(`explainNode`)가 같이 쓴다. `isRequiredFailure`는 아래를 막는 실패(`optional`이 아닌 노드의 실패)를 정하고, 막힘 표시(`markBlocked`)와 `msh wait`의 실패·완료 판정이 같이 쓴다. 끝났는지는 `isTerminal`, 성공처럼 보는지는 `isOk`로 보며, `msh org`의 완료 수와 남은 일(건너뛴 노드는 끝난 것)도 이것을 쓴다.

화면에 보일 단계(`NodePhase`: done, failed, blocked, working, queued, user, lead, member, pending, removed)는 `core/phase.ts`의 `phaseOf`가 상태와 담당(`routeOf`)만 보고 정한다. `buildMapData`가 노드마다 `MapNode.phase`로 싣고, 다시 읽을 속도(`paceOf`), 지도 화면(`packages/ui/app/phase.ts`는 표시 순서와 이름만 둔다)이 모두 이 값을 읽는다. `phase.ts`는 아무것도 import하지 않아 지도 화면은 브라우저용 하위 경로 `@mshr/core/phase`로 같은 코드를 쓴다.

### 사용자 승인

`approve` 노드의 물음과 답은 `core/src/approval.ts`가 맡는다. 준비되면 워커가 물음 id(`ask`)를 붙여 `ready`를 기록하고, 리드가 사용자에게 물은 뒤 `msh approve`나 `msh reject`로 답을 기록한다. 배정하지 않으므로 `msh next`로 받을 수 없고, 답은 열려 있는 물음의 id로만 받는다.

- 승인은 노드 캐시를 쓰지 않는다. `state.ts`가 유효한 물음과 답(`asks`)을 이벤트에서 계산한다. 위쪽 노드가 하나라도 다시 실행되면 출력이 같아도 버리고 새로 묻는다. 직접 `rerun`하거나 계획을 바꿔도 버린다.
- `msh run`을 다시 불러도 위쪽이 모두 캐시로 넘어가고 근거(위쪽 노드의 키, 이 노드의 `inputs`)와 승인이 미치는 파일이 같으면 물음과 답을 유지한다.
- 통과한 검사와 리뷰, 사용자의 승인은 모두 그때 본 파일에 대한 것이다. 파일이 바뀐 뒤에 그 기록으로 나아가지 않도록 네 때에 견준다: 묻기 전, 승인할 때, 승인받은 명령을 시작하기 직전, `msh run`을 다시 부를 때.
- **묻기 전**에는 본 뒤에 파일이 바뀐 확인을 먼저 다시 한다(`before`가 든 `reset`). 무엇이 낡았는지는 `core/outdated.ts`의 `outdatedBefore`만 정한다.
  - 검사(`inputs`가 있는 run 노드)는 돌기 시작할 때 읽은 내용과 견준다. 도는 동안 바뀌어 캐시하지 못한 성공도 낡은 것이다. 승인받아 한 일(배포)은 확인이 아니므로 되풀이하지 않는다.
  - 검사와 승인 사이에서 agent 노드가 일했으면 그 앞의 검사는 고치기 전의 상태를 본 것일 수 있다. 바뀐 파일을 그 작업 뒤의 다른 검사가 `inputs`에 적었으면 다시 하지 않는다. 아무도 보지 않았으면 다시 하되, 끝난 agent 작업은 검사의 출력이 달라져도 다시 맡기지 않는다. `result`를 내는 노드와, 에이전트가 고쳐 쓴 `outputs`를 만든 노드는 다시 하지 않는다.
  - 낡은 검사만 다시 돌리고 그 사이의 명령은 그대로 둔다: 버전 올리기처럼 되풀이하면 안 되는 것일 수 있다. `outputs`나 `result`를 내는 노드면 그것을 쓰는 명령까지 다시 평가한다.
  - 리뷰(`reviewOf`)는 맡길 때 리뷰할 파일의 내용을 `key.json`의 `reviewed`에 적어 두고 견준다. 리뷰받는 노드가 `outputs`를 적었으면 그 파일, 아니면 커밋하지 않은 파일과 그 작업이 시작된 뒤 커밋한 파일이다. 다른 팀의 `owns`는 뺀다. 내용만 보므로 커밋만 했거나 관계없는 파일이 생긴 것은 바뀐 것이 아니다. 리뷰 뒤에 agent 노드가 더 일했으면 지적을 받아 고친 것으로 보고 다시 맡기지 않는다.
  - 자기 입력을 늘 고치는 명령이면 끝나지 않으므로 검사는 두 번, 리뷰와 뒤의 명령까지 도는 것은 한 번만 다시 하고, 그래도 바뀐 파일은 물음에 `unchecked`로 적어 사용자에게 알린다.
- **승인 한 번이 미치는 파일**은 `core/approval-files.ts`가 정한다: 이 노드의 `inputs`, 위쪽 노드의 `inputs`와 `outputs`, 리뷰가 본 파일, 그리고 이 승인으로 하는 명령(run 노드만 거쳐 닿는 것)의 `inputs`. 명령의 `inputs`는 승인 노드에 따로 적지 않아도 들어간다. 나란히 도는 다른 갈래가 `outputs`로 만드는 파일은 뺀다.
  - 물을 때의 내용을 `runs/<node>/approved.json`에 적는다. 승인받은 뒤의 작업이 끝날 때마다 그 작업이 스스로 바꾼 파일(버전 올리기, 빌드)은 지금 내용으로 맞춰, 그것으로는 다시 묻지 않는다.
  - 도는 동안 바뀐 파일을 그 작업이 바꿨는지 밖에서 바꿨는지는 파일만 보고 알 수 없어, 그래프에 적은 것으로 가른다(`settleApproved`, `later-edits.ts`와 같은 규칙). `outputs`에 적은 파일은 그 작업이 바꾼 것이다. `outputs`를 적지 않은 agent 작업은 파일을 고치라고 승인받은 일이라 바뀐 것을 모두 그 작업의 것으로 본다(worktree에서 일했으면 반영한 파일만). `outputs`를 적은 명령이 도는 동안 바뀐 나머지 파일은 밖에서 바뀐 것이다. 그 밖에는 알 수 없는 것(`unclear`)으로 적는다.
  - 알 수 없는 것만 바뀌었으면 남은 명령을 시작하기 직전에 묻는다. 남은 명령이 없으면 묻지 않는다. 물음에는 그때 돌던 작업을 `during`으로 적고, 승인하면 앞의 답을 이어 간다(`continues`: 답의 출력 해시가 같다). 버전 올리기처럼 그 작업이 바꾼 것일 수 있는데 되풀이하면 안 되기 때문이다. 밖에서 바뀐 것이 확실하거나, 그 뒤에 또 바뀌었거나, 다른 안을 골랐거나, 승인 앞의 일을 `rerun`했으면 새 승인이라 아래를 모두 다시 한다.
  - 승인받은 명령을 시작하기 직전에 바뀌어 있으면 시작하지 않고 그 승인의 물음과 답을 버린 뒤(`lapsed`가 든 `reset`) 다시 평가한다. 실패 뒤의 재시도와 `rerun`도 같다. 승인받은 다른 작업이 아직 돌고 있으면 끝날 때까지 기다렸다가 정한다. 그 작업의 `outputs`만 바뀌었으면 기다리지 않는다.
- 물은 뒤 파일이 바뀌면 승인을 기록하지 않는다. 승인할 때 잠금 안에서 위의 파일을 다시 견준다. 바뀐 파일을 적은 위쪽 run 노드와 리뷰, 그 아래만 다시 평가하고(`ids`가 든 `reset`: 돌고 있거나 맡긴 작업은 그대로 둔다) 새로 묻는다. 그 검사가 실패하면 승인은 막힌다. 새 물음에는 지난번에 물은 뒤 바뀐 파일을 `changed`로 적는다.
  - agent 노드가 적은 파일만 바뀌었으면 작업을 다시 맡기지 않고, 바뀐 파일을 알리며 다시 묻는다. 다시 맡기면 사용자가 방금 고친 것을 덮을 수 있다. 고친 `outputs`는 이때 그 노드의 결과로 받아들이고(5절 `hand-edits.ts`) 거기서 승인까지의 명령도 다시 평가해, 승인한 뒤의 `msh run`이 같은 내용을 또 묻지 않게 한다. 사이에 다른 agent 노드가 있으면 받아들이는 일을 다음 `msh run`으로 미룬다.
  - 보지 못하는 것이 있다: 아무 노드도 `inputs`나 `outputs`에 적지 않은 파일(`inputs` 없는 검사가 승인 앞에 있으면 `msh plan`이 알린다), `review:`가 아니라 지시문으로만 리뷰를 맡긴 agent 노드가 본 코드, Git이 없는 폴더에서 `outputs`를 적지 않은 작업의 리뷰, 묻기 전에 손댄 명령의 `outputs`, 명령이나 agent 작업이 도는 동안 밖에서도 고친 그 작업의 `outputs`. 승인이 없는 그래프에서는 통과한 검사를 다시 견주지 않는다.
  - 거절은 파일이 바뀌었어도 그대로 기록한다. 아래로 나아가는 것이 없고, 사용자가 적은 이유를 잃지 않아야 한다.
- 승인 한 번은 명령을 한 번 성공시키는 것까지만 허락한다. `inputs`를 선언하지 않은 run 노드도 승인 노드를 바로 기다리거나 run 노드만 거쳐 이어지면(승인 → 배포 → 태그), 그 승인이 유지되는 동안은 `msh run`을 다시 부르거나 다른 노드를 더해도 지난 성공을 쓴다. 실패했거나 멈췄으면 같은 승인으로 다시 시도하고, 직접 `rerun`하거나, 명령이나 위쪽 출력이 바뀌거나, 선언한 `outputs`가 바뀌면 다시 돈다. 명령이 스스로 `inputs`를 바꿨으면(`outputs`에도 적은 파일이어도) 바꾼 뒤의 내용으로도 캐시해(`approvedKey`) 되풀이하지 않는다. 승인과의 사이에 agent 노드가 있으면 에이전트가 고친 파일을 보는 검사일 수 있어 평소처럼 늘 돈다. 조건(`when`)이 맞지 않아 묻지 않고 건너뛴 승인은 세지 않는다. 어떤 승인을 따르는지는 `core/approval-scope.ts`의 `approvalsFor`만 정한다. 바로 기다리는 승인의 답은 상위 출력으로, run 노드를 거친 승인의 답은 `approvals`로 캐시 키에 들어가서, 중간 명령의 출력이 같아도 다시 승인하면 다시 돈다.
- 답의 출력 해시에는 물음 id가 들어간다. 같은 말로 다시 승인해도 아래 노드는 새로 돈다(앞의 답을 이어 가는 물음은 빼고).
- 거절은 실패다. `fixes`가 있으면 이유를 노트로 붙여 그 노드를 다시 돌리며, 사람이 매번 판단하므로 횟수 제한이 없다. 거절을 무시하게 되는 `optional`은 받지 않는다.
- `msh wait`는 새 물음에 한 번 `approval`로 깨우고, 달리 진행할 일이 없으면 다시 `approval`을 돌려준다. 기다리는 물음과 답하는 명령은 상태 표에 늘 나온다.
- 고를 안(`options`)이 있으면 하나를 골라야 승인된다. 안의 모양과 검사는 `core/options.ts`가 맡는다. 고른 안의 값은 노드의 `result`로, 보이던 글은 요약 맨 앞에 남아 아래 노드의 `when`과 프롬프트가 다른 결과처럼 읽는다. 값이 나올 수 있는 것뿐이므로 `msh plan`이 `when`을 미리 맞춰 본다. 승인을 다시 쓸 때는 고른 값도 함께 남고, 안을 바꾸면 물음이 달라진 것이라 새로 묻는다. 추천(`recommend`)은 표시만 한다: 미리 골라 두면 읽지 않고 승인한 것과 구분할 수 없다.
- 답한 사람이 정말 사용자인지는 msh가 확인할 수 없다. 멤버 세션(`MSHR_MEMBER`)의 답만 거절하고, 나머지는 스킬이 리드에게 지시한다. 사용자가 화면에서 직접 한 답은 `via`로 구분해 남긴다(아래).

### 배정 상태 기계

agent 노드의 배정(누가 쥐고 있고, 그 결과를 받을지)은 `core/src/assign.ts`의 전이표 하나로 정한다. 배정을 바꾸는 이벤트(claim, release, stage, applied, 배정의 finish)는 `decide(state, command)`만 만들고 `transition`만 그래프 잠금 안에서 기록한다. 다른 코드가 이 이벤트를 직접 기록하면 테스트(`assign.test.ts`)가 실패한다.

| 지금 | 명령 | 조건 | 다음 |
| --- | --- | --- | --- |
| ready | claim | 리드 또는 멤버 | claimed (새 token; 멤버 worktree를 맞춘 커밋 base) |
| ready, failed, claimed | takeover | 리드 (`--takeover --plan <id>`) | claimed (새 token, 이전 배정은 끝남) |
| claimed | revoke | msh release, 멤버 종료, 재배정 (잠금 안에서 본 token으로) | ready |
| claimed | yield | 같은 token (`msh hand-back`). 도는 헤드리스 실행이면 그 실행이 끝날 때 pending | ready |
| claimed | stage | 같은 token | claimed (반영 예정 커밋과 반영 계획) |
| claimed | applied | 같은 token, stage한 커밋 | claimed (체크포인트) |
| claimed | finish | 같은 token, 반영 예정이 모두 확인됨, 이 버전 형식의 배정 | succeeded |
| claimed | fail | 같은 token | failed |
| claimed | reset (`msh run`) | | claimed (같은 token, 그래프 판이 오름). 상위 노드를 다시 평가한 결과가 다르면 그때 pending |
| 그 밖의 무엇이든 | plan, patch, reset, rerun, requeue | | pending (이전 token은 죽음, 그래프 판이 오름) |

- **토큰 없이 배정을 끝내는 길은 없다.** `msh next`, `msh work`가 받은 token이 든 `msh done/fail --claim <token>` 명령을 그대로 출력한다. 리드가 직접 끝낼 때는 `--takeover --plan <id>`로 자기 token을 받는다. 그래서 늦게 도착한 이전 담당자의 완료는 늘 거절되고 아무것도 기록되지 않는다. 마무리 명령은 CLI가 만들고, token은 그 배정을 쥔 세션에게만 보인다 (`msh task <id>`: 멤버 터미널의 세션 id가 배정의 세션일 때, 리드는 리드가 쥔 배정). token이 없다고 `--takeover --plan <id>`로 바꿔 내밀지 않는다: takeover는 쥔 멤버의 배정을 끝내고 그 worktree를 반영하지 않는 별개의 결정이라 따로 표시한다. `msh done/fail`은 `--file`, `--result-file`을 읽기 전에 배정부터 확인하고, core가 잠금 안에서 한 번 더 확인한다.
- **`msh run`은 맡긴 작업을 풀지 않는다.** 맡은 쪽은 계속 일하고 있으므로, 풀면 같은 작업이 두 번 나간다. `deriveState`는 reset 때 배정이 받은 상위 출력(`depOutputs`)을 `claimDeps`에 적어 두고 `stale`로 표시한다. 상위 노드가 모두 다시 끝나면 출력을 비교해, 같으면 표시를 지우고 다르면 배정을 거둔다. 확인 전에 들어온 결과는 도는 중에 stale이 된 실행처럼 다룬다: 성공은 받은 키로 캐시에 남기고 다시 평가하며(키가 그대로면 캐시 적중), 실패는 다시 내놓는다. 확인 전에 배정을 풀면 ready가 아니라 pending으로 간다. 맡은 쪽이 일하면서 바꿨을 수 있으므로 노드 자신의 `inputs` 변화로는 거두지 않는다. 담당자가 사라졌으면 `msh release`로 푼다.
- **거둔 배정의 서브에이전트는 아직 일하고 있다고 본다.** msh는 클라이언트 서브에이전트를 멈출 수 없으므로, 늦은 완료를 거절해도 파일은 계속 바뀔 수 있다. `deriveState`는 결과 없이 끝난 서브에이전트 배정을 `strayWorkers`에 모은다. rerun·patch뿐 아니라 상위 결과 변경, takeover, 새 계획으로 끝난 배정도 같은 자리에서 잡고, `msh release`로 일부러 되돌린 것은 뺀다. 편집 명령은 거둔 즉시, `msh next`는 그 노드를 다시 맡길 때 `stopFirst`로 이전 서브에이전트를 먼저 멈추라고 리드에게 알린다. 멤버에게는 그 세션의 터미널에 직접 알린다.
- **배정이 쓸 작업 공간은 claim 때 확정된다.** claim 이벤트에 멤버 worktree 경로와 맞춘 커밋(base)이 함께 기록되고(없으면 null), 완료는 members.json을 다시 찾지 않고 이 값을 그대로 쓴다. 이 필드가 없는 멤버 배정은 예전 형식이라 완료를 받지 않는다 (아직 배포 전이라 이관하지 않는다: `msh release` 후 다시 받는다).
- **완료는 잠금 하나 안에서 한다.** `msh done`은 배정 확인, 작업 공간 커밋, 산출물 확인, 반영, 완료 기록을 그래프 잠금 하나 안에서 한 번 읽은 상태로 한다. 그 사이 배정이 넘어가거나 노드가 바뀌거나 그래프가 초기화될 수 없다.
- **멤버가 하는 일은 배정에서 나온다.** members.json에는 세션 정보(세션 id, 팀, 역할, 터미널)만 있고, worktree 경로는 세션 id에서 나오며, 지금 쥔 노드와 반영 기준 커밋은 이벤트 로그의 claim에 있다.
- **워커 이벤트에는 그래프 판(rev)이 붙는다.** 노드를 다시 대기시키는 기록(plan, patch, reset, requeue)마다 판이 오르고, 옛 판으로 계산한 ready/start/캐시 결과는 상태에 반영되지 않는다. 워커는 고른 판이 그대로이고 노드가 아직 pending인지 잠금 안에서 확인하고 start를 기록한 뒤에만 프로세스를 띄운다. 그 사이 그래프가 바뀌었으면 옛 명령을 돌리지 않고 새 판으로 다시 고른다.

### 보장하는 것 (불변식)

범위: 한 호스트에서 같은 저장소의 `.mshr/`를 쓰는 msh 프로세스들 (이름 있는 그래프 여럿 포함). 여러 호스트나 공유 파일 시스템, 예전 버전 msh와 섞어 쓰는 것은 범위 밖이다 (배포 전이라 예전 형식은 이관하지 않고 거절한다).

1. **기록은 잠금 안에서만.** 모든 이벤트는 그래프 잠금 안에서 쓴다. 배정을 바꾸는 이벤트는 `assign.ts`의 `decide`만 만든다.
2. **잠금은 빼앗기지 않는다.** 잠금은 그래프마다 하나(graph.lock)와 본 트리에 하나(tree.lock)다. 둘 다 소유자를 적은 디렉터리를 rename해 원자적으로 잡힌다. 살아 있는 소유자의 것은 얼마나 오래 쥐고 있든 누구도 지우지 않고, 각자 자기 것만 푼다. 같은 호스트에서 소유자 프로세스가 죽었을 때만 치우며(Linux 샌드박스 안팎처럼 PID 네임스페이스가 다르면 생사를 알 수 없어 치우지 않는다), 죽은 잠금 X를 지울 권리는 `X.reclaim-<그 소유자 id>` 잠금을 잡은 한 프로세스에게만 있다: 확인한 잠금과 지우는 잠금이 늘 같다.
3. **결과는 지금 배정만 낸다.** 완료와 실패는 지금 배정의 token(또는 리드의 takeover)으로만 기록된다. `msh done`은 배정 확인부터 완료 기록까지 잠금 하나 안에서 한 번 읽은 상태로 하므로, 그 사이 배정, 노드 정의, 그래프 판이 바뀔 수 없다.
4. **옛 판의 결정은 실행되지 않는다.** 노드를 다시 대기시키는 기록(plan, patch, reset, requeue)은 그래프 판을 올린다. 워커는 고른 판이 그대로이고 노드가 아직 pending일 때만 start를 기록하고, 그 뒤에만 프로세스를 띄운다.
5. **본 트리는 Git이 쓰고, 다시 해도 같다.** 멤버 worktree의 변경은 계획(바뀌는 경로와, 지금 본 트리에 얹기 전후의 트리 객체)을 stage에 기록한 뒤 `git read-tree -m -u`로 설치한다. 줄 끝 변환, 심볼릭 링크와 상위 경로, 디렉터리와 파일 교체, 추적하지 않는 파일 보호, 파일 권한(실행 비트는 계획대로, 나머지는 umask)은 `git checkout`과 같은 규칙을 따른다. msh는 파일을 직접 쓰거나 chmod하지 않는다. 계획의 두 트리는 반영이 확인될 때까지 배정마다 따로 `refs/mshr/plans/<프로젝트>/<token>/<커밋>`에 ref로 붙잡아 둬 `git gc`가 치우지 않는다. 계획과 설치는 본 트리 잠금 안에서 하므로 이름 있는 그래프들도 차례로 쓴다. 중단 지점별로:
   - 커밋이나 산출물 확인 중에 멈춤: 아무것도 기록되지 않았고 본 트리는 그대로다.
   - stage 뒤, 설치 전에 멈춤, 또는 Git이 경로들을 차례로 바꾸는 사이에 멈춤: 본 트리의 각 경로는 계획의 전이거나 후다. 다시 done하면 나머지를 설치한다.
   - 설치 뒤, applied 전에 멈춤: 다시 done하면 이미 후라서 건너뛰고 체크포인트만 남긴다.
   - applied 뒤, finish 전에 멈춤: 다시 done하면 그 뒤 변경만 반영하고 끝낸다.
   - 계획을 세울 때 이미 겹치면(사용자 편집 포함): 아무것도 쓰지 않고 노드를 실패로 기록한다. 멤버의 변경은 커밋으로 남는다.
   - stage 뒤 설치하려는데 누가 같은 경로를 바꿔 전도 후도 아니면: 아무것도 더 기록하지 않고 배정과 stage를 그대로 둔다. 안내대로 `git restore`로 경로를 되돌리면 같은 `msh done`이 이어서 설치한다.
6. **작업 공간은 배정에, 배정은 세션에 묶인다.** 반영할 worktree와 기준 커밋은 claim 때 기록된 값만 쓴다. 멤버는 배정을 하나만 쥔다: 쥔 배정이 있으면 `msh work`는 새 노드를 주지 않고 그 배정을 다시 보여 주므로, 끝나기 전에 그 worktree가 다른 배정을 위해 맞춰지지 않는다. 멤버 세션은 core의 `session.ts`가 만들고 찾고 끝낸다: 등록할 때 고유 세션 id를 주고, 세션과 worktree를 기록·준비한 뒤에만 터미널을 띄워 `MSHR_SESSION`으로 넘긴다 (그래서 등록이 끝나기 전에 그 세션으로 배정받을 길이 없다). 세션 id를 준 호출은 그 세션이 지금 등록돼 있을 때만 무엇이든 바꾸고, 주지 않은 호출은 새 세션 등록뿐이다 (살아 있는 같은 이름이 있으면 거절). claim은 이름과 세션을 함께 기록하고, 회수는 세션 단위로 하며, 멈췄거나 바뀐 세션은 claim하지도 token을 보지도 못한다. 세션 id가 없는 예전 members.json은 거절한다. worktree 경로도 고유 id로 나눈다 (`<그래프>/members/<멤버>/<세션>`, 헤드리스는 `<그래프>/runs/<노드>/<시도 id>`). 그래서 같은 이름으로 다시 띄운 멤버와 러너가 옛 세션의 배정이나 worktree를 건드리지 않는다. 세션은 등록할 때 일할 곳(자기 worktree 또는 본 트리)이 정해지고 바뀌지 않는다: 배정의 작업 공간은 팀의 지금 설정이 아니라 세션에서 나오고, 격리 방식이 다른 팀으로의 이동(`msh move`, `msh work --team`, 팀 합치기)은 거절한다 (열린 터미널이 그 자리에서 일하기 때문). 작업 보존 규칙은 `preserveWork` 하나다: 커밋하지 않은 수정과, 마지막으로 본 트리와 같았던 지점(`refs/mshr/clean/<프로젝트>/<id>`: 맞춘 스냅숏이나 반영된 커밋) 이후의 커밋은 `refs/mshr/kept/<프로젝트>/<세션 또는 시도 id>/<커밋>`에 붙잡는다. worktree를 다시 맞추기 전(`syncWorktree`), 지우기 전(`retireWorktree`, 지우는 길은 이것 하나), 반영이 충돌해 커밋을 알리는 때 이 규칙을 쓰고, 멤버와 헤드리스 실행이 같이 쓴다. 보존하지 못하면 맞추거나 지우지 않고 그 경로와 이유를 알리며, 그 worktree는 주인(멤버 세션 또는 실행 시도)과 함께 `.mshr/kept-worktrees.json`에 남고, 고친 뒤 `msh worktrees clean`이 남긴 것만 다시 정리한다 (살아 있는 세션과 실행은 건드리지 않는다). 기록과 재시도는 `worktree.ts`가 맡아 멤버와 헤드리스 실행이 같이 쓴다. 헤드리스 시도의 worktree는 start가 승인된 뒤에 만든다. 작업 공간 기록이 없는 예전 형식의 멤버 배정은 완료를 받지 않는다.
7. **token은 쥔 쪽만 본다.** 상태 조회 출력(`msh show --json` 등)은 token과 반영 계획을 뺀 상태를 낸다. core API는 문자열 token이나 `takeover: true`와 `planId`의 조합만 받고, 토큰 없는 finish 기록은 워커의 실행 결과(running)와 대기 중 노드의 캐시·건너뛰기만 받는다. `msh task`는 `--as`가 없으면 멤버 터미널의 `MSHR_MEMBER`로 보고, 호출한 터미널의 세션 id(`MSHR_SESSION` 또는 `--session`)가 그 배정의 세션일 때만 token을 보여 준다 (core의 `viewTask`).

보장하지 않는 것: Git이 파일 하나를 쓰는 도중에 프로세스가 죽어 그 파일이 비거나 일부만 남은 경우. 다시 done하면 충돌로 멈추고 (배정은 그대로 남는다), 안내에 나오는 `git restore --source=refs/mshr/plans/... --worktree -- <경로>`로 계획한 내용을 되돌려 놓은 뒤 다시 done한다. 설치 중에 멈추면 다시 done할 때까지 일부 경로만 바뀐 본 트리가 보인다. msh 밖에서 본 트리를 고치는 것은 잠금을 거치지 않으므로, Git이 확인한 직후와 쓰기 사이의 아주 짧은 틈은 막지 못한다 (그 밖의 겹침은 충돌로 알릴 뿐 합치지 않는다). 기존 파일의 0600 같은 권한은 `git checkout`처럼 umask로 바뀐다.

### 리뷰가 반복해서 찾은 것과 규칙

PR #2와 PR #3의 리뷰 지적은 대부분 여섯 가지 모양이었다. 같은 모양은 새 코드에서도 다시 나오므로, 코드는 아래 규칙을 따른다.

| 모양 | 리뷰가 찾은 예 | 규칙 |
| --- | --- | --- |
| 확인과 실행이 갈라짐 | 여러 명령이 각자 읽고 배정을 기록함, 토큰 확인 전 파일 읽기, 워커가 고른 뒤 그래프가 바뀜, done의 커밋이 잠금 밖, takeover 사이 노드 교체, `msh run` 초기화 뒤 옛 판단, 같은 멤버의 두 배정, 그래프 간 동시 설치, 잠금을 확인한 뒤 다른 잠금을 지움 | 판단과 기록은 그 자원의 잠금 하나 안에서 한 번 읽은 상태로 한다. 잠금 밖에서 내린 판단은 기록 직전에 잠금 안에서 전제(그래프 판, 노드 상태, 소유자 id)를 다시 확인한다 (`transition`, `recordIf`, `patchGraph`의 `rev`, `removeInstance`). |
| 하위 계층이 아는 것을 다시 구현 | 역방향 패치로 반영 여부 추측, 이스케이프된 경로, 파일 모드, CRLF, 권한, 상위 심볼릭 링크, 디렉터리↔파일 교체, 설치 도중 복구, 참조 없는 객체 | Git이 아는 것(경로, 체크아웃, 줄 끝, 권한, 객체 보존)은 Git 명령과 ref로 한다. msh가 직접 보장할 수 없는 것은 보장 범위에서 빼고 문서에 적는다. |
| 없음을 다른 뜻으로 읽기 | token 없음 = takeover, `takeover: false`, 소유자 없는 잠금, workspace가 없는 예전 배정, 토큰 없는 finish | 의미는 명시적인 값으로만 전한다 (문자열 token, `takeover === true`, `workspace: null`). 값이 없으면 거절한다. |
| 진실이 두 곳, 또는 기록보다 앞선 부수 효과 | members.json의 작업·기준 커밋, members.json에서 다시 찾은 worktree, 멤버 종료가 worktree를 먼저 지움, 조회 출력의 token, 이름을 이어 붙인 worktree 경로 | 상태는 이벤트 한 곳에서 나온다. 부수 효과(프로세스 실행, 터미널, worktree 삭제)는 기록한 뒤에 한다. 공유 파일은 그 잠금 안에서만 고친다 (`editMembers`, `tree.lock`). |
| 이름이나 내용으로 식별 | 내렸다 다시 올린 같은 이름 멤버가 옛 배정을 이어받음, 러너와 멤버의 worktree 경로 충돌, 멤버 이름으로 배정 회수, 맞추기가 다른 세션 기록을 옛 값으로 덮어씀, after 해시로 붙인 계획 ref, 멤버 터미널의 `msh task`를 리드로 봄 | 누구·무엇인지는 고유 id(세션 id, 배정 token, 실행 시도 id)로 가른다. 이름은 보여 주는 용도로만 쓴다. 공유 기록은 같은 세션일 때 바뀐 칸만 고친다. |
| 한 엔티티의 책임이 여러 곳에 흩어짐 | CLI가 터미널을 띄운 뒤 worktree를 등록, 옛 터미널의 `msh work --team`이 거절 전에 새 세션의 팀을 바꿈, `msh task`가 이름으로 세션을 찾음, 세션 없는 예전 기록이 리드와 같은 주인으로 보임, 시작이 거절된 러너와 재등록된 멤버의 worktree가 남음, 보존에 실패해도 worktree를 지움, 충돌로 알린 커밋에 ref가 없음, 팀 이동이 열린 터미널과 다른 작업 공간을 배정에 줌, 팀 합치기의 검사·그래프 수정·세션 이동이 따로 잠금, 정리 실패한 worktree를 다시 찾을 길이 없음(러너의 것 포함), 재시도 안내가 다른 세션까지 멈춤, 명령 안내마다 그래프 옵션을 따로 붙임 | 엔티티마다 주인 모듈 하나가 만들기·찾기·바꾸기·끝내기를 모두 한다 (아래 표). 다른 모듈과 CLI는 그 API만 부르고, CLI는 터미널·출력 같은 부수 효과만 콜백으로 맡는다. core는 주인 모듈 밖에서 쓰면 안 되는 함수(`editMembers`, worktree 만들기·지우기)를 내보내지 않는다. |

리뷰가 짚지 않았지만 같은 모양이라 함께 고친 경로:

1. 워커의 모양 변경(펼치기, 플래너 연산)이 계산한 판과 다른 그래프에 적용될 수 있었다: `patchGraph(..., { rev })`가 판이 다르면 `StaleGraph`로 거절하고 워커가 다시 계산한다.
2. 펼치기 실패 기록, budget 신호, 자동 재시도 requeue가 잠금 밖 판단 그대로 기록됐다: 모두 `recordIf`로 전제를 다시 확인한다.
3. 헤드리스 실행이 끝났을 때 노드가 그 사이 바뀌었어도 worktree를 본 트리에 반영했다: 결과 기록(반영, 캐시, finish)을 잠금 하나 안에서, 그 실행이 지금도 노드의 실행일 때만 한다. 플래너 결과 검증도 그 안에서.
4. 워커 시작 때 고아 실행의 requeue가 잠금 밖이었다.
5. members.json을 잠금 없이 읽고 고쳐 썼다 (등록, 이동, 맞추기, 팀 합치기): 모두 `editMembers` 한 함수로, 그래프 잠금 안에서 한다. 인원 확인과 등록, 쥔 노드 확인과 이동도 같은 잠금 안이다.
6. `msh members up`이 터미널을 먼저 띄우고 기록했다: 이름을 먼저 예약하고 띄운다 (실패하면 예약을 되돌린다).
7. `msh members down`이 worktree를 먼저 지우고 배정은 나중에 거뒀다: 멤버 삭제와 배정 회수를 한 잠금 안에서 기록한 뒤 터미널과 worktree를 치운다.
8. 멤버 맞추기의 미뤄 둔 이동이 잠금 밖 상태로 적용됐다: 잠금 안에서 다시 확인하고, 깨우기(터미널에 글 보내기)는 기록한 상태를 보고 한 뒤 다시 기록한다.
9. 토큰 없는 finish 기록이 배정된(claimed) 노드도 끝낼 수 있던 상태 규칙.
10. 멤버 맞추기(reconcile)가 읽은 멤버 기록 전체를 다시 써서, 그 사이 다른 명령이 바꾼 상태를 되돌릴 수 있었다: 같은 세션일 때 바뀐 칸만 고친다.
11. `msh members up`의 예약, `msh work`의 등록 확인, 멤버 이동이 이름만 봤다: 모두 세션까지 확인한다.
12. `msh ask`로 물은 질문의 답, 위쪽 변경으로 풀린 배정의 알림이 이름의 지금 터미널로 갔다: 물은 세션(`askedSession`), 배정을 쥐었던 세션에만 보낸다.
13. `msh members down`, 같은 이름 재등록, 띄우기 실패, 헤드리스 실행의 끝이 각자 worktree를 지웠다: `retireWorktree` 하나로 모으고, 반영 안 된 작업은 `preserveWork`로 ref에 남긴다. 남기지 못하면(예: `index.lock`) 지우지 않고 경로와 이유를 알린다.
14. T3 Code 어댑터는 env를 넘기지 못해 부트 메시지에 변수를 적는다: `MSHR_SESSION`도 함께 적는다.
15. worktree를 다시 맞출 때(`syncWorktree`) 남은 작업을 따로 커밋만 하고 ref 없이 버렸다: 같은 `preserveWork`로 붙잡는다.
16. `msh team rm`도 살아 있는 멤버 검사와 그래프 수정이 따로였다: 합치기와 함께 core(`removeTeam`, `mergeTeams`)가 한 잠금 안에서 한다.
17. 오류 메시지와 멤버 터미널로 보내는 알림의 msh 명령에는 `-g`가 붙지 않았다: 출력, 오류, 알림, JSON의 `commands`가 모두 `core/commands.ts`의 `mshCommand` 하나를 거친다.
18. 남긴 worktree의 기록과 재시도가 멤버 세션 쪽에만 있어, 헤드리스 실행이 남긴 것은 다시 찾을 수 없었고 재시도 안내가 다른 멤버까지 멈추는 `msh members down`이었다: `worktree.ts`의 `retireWorktree`가 모든 주인의 것을 기록하고, `msh worktrees clean`이 남긴 것만 다시 정리한다.

### 엔티티와 주인 모듈

엔티티마다 만들기·찾기·바꾸기·끝내기를 한 모듈이 한다. `core/`는 `packages/core/src/`, `project/`는 `packages/project/src/`, `bridge/`는 `packages/desktop/bridge/`다. 표의 "쓰는 쪽"은 그 모듈의 API만 부른다. 실행할 때 두 모듈이 서로 부르지 않는다. 서로 물리면 함께 쓰는 것을 맡을 모듈로 옮긴다(`core/modules.test.ts`가 core, project, settings, 앱의 `bridge/`에서 확인한다). 앱의 `bridge/`는 층의 순서와, 기능끼리 부르지 않는지도 확인한다. 앱의 창(`packages/desktop/src/`)은 `bridge/`와 같은 이름의 기능으로 나뉘어 있고, 기능의 상태를 다른 기능이 만지지 못하는 것은 Rust의 비공개 칸이 막는다.

| 엔티티 | 식별 | 주인 모듈 | 만들기 | 찾기 | 바꾸기 | 끝내기 | 쓰는 쪽 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 멤버 세션 | 세션 id | `core/session.ts` | `joinSession`(msh work), `startSessions`(members up) | `currentSession`, `loadMembers`(읽기 전용) | `joinSession`(팀·역할), `moveSession`, `markIdle`, 맞추기(`reconcileMembers`가 `editMembers`로 같은 세션의 바뀐 칸만) | `stopSessions`, 같은 이름 재등록 | CLI는 터미널 띄우기·닫기 콜백과 출력만 |
| 배정(claim) | 배정 token | `core/assign.ts` (`decide`/`transition`), `core/agent.ts` (`claimNext`, `viewTask`, `completeAgent`, `failAgent`), `core/client.ts` (`claimForClient`) | `claimNext`가 `decide`로 (리드의 클라이언트 몫은 `claimForClient`가 `claimNext`로) | `viewTask`(token은 쥔 세션만), `finishable`, `held` | `stage`, `applied` (`transition`) | `finish`, `fail`, `revoke`(노드 id 또는 세션 id), `takeover` | `agent.ts`, `client.ts`, `session.ts`, CLI `msh release` |
| 멤버 worktree | 세션 id (`members/<이름>/<세션>`) | `core/session.ts` (경로·수명, 세션의 `workspace`), `core/worktree.ts` (Git 조작) | 세션 예약 뒤 `startSessions`, 또는 claim 때 `claimNext` | `memberWorktree`, 배정의 `claimWorkspace` | `ensureWorktree`·`syncWorktree`는 본 트리 잠금 안에서 스냅숏 생성 | `retireWorktree` (세션 끝, 재등록, 띄우기 실패) | `agent.ts`(반영) |
| 반영되지 않은 작업 | worktree id + 커밋 | `core/worktree.ts` (`preserveWork`) | 맞추기·지우기 전, 반영 충돌 때 | `refs/mshr/kept/<프로젝트>/`, `msh gc`의 `keptRefs` | | `msh gc --kept` (`core/gc.ts`), 또는 사람이 직접 (`git update-ref -d`). `--kept` 없는 `msh gc`는 지우지 않고 개수만 알린다 | 멤버, 헤드리스 실행 |
| 쓰지 않는 상태 | 캐시 키, 노드 id, ref 이름 | `core/gc.ts` (`gcStore`가 살아 있는 것을 판단), `core/worktree.ts` (`listMshrRefs`, `deleteRef`, `listWorktreePaths`, `pruneWorktrees`) | | `gcStore({ dryRun: true })` (잠금·디스크 쓰기 없음) | | `gcStore`: 그래프 잠금 안에서 그 그래프의 참조 없는 오래된 캐시(`days`, 기본 7일), 지워진 노드의 `runs/<노드>/`, 지난 배정의 `upstream-<token>.json`·`result-<token>.json`. 그래프 잠금 → 본 트리 잠금 안에서 `tmp/index-<pid>-<uuid>`, 이 프로젝트(`projectRefKey`)의 주인 없는 `refs/mshr/clean/<프로젝트>/*`(살아 있는 worktree·멤버 세션·남긴 worktree는 기본과 `.mshr/graphs/<이름>`의 모든 그래프에서 엄격히 확인; `-z`가 없는 구버전 Git `--porcelain` fallback에서는 삭제 생략), 진행 중인 stage가 아닌 `refs/mshr/plans/<프로젝트>/*`, `git worktree prune`. 다른 프로젝트와 구형식 ref는 건드리지 않는다. 그래프 디렉터리나 소유권 파일을 읽지 못하면 아무것도 지우지 않고 멈춘다 | CLI `msh gc` |
| 작업의 worktree | 작업 id + 저장소 (`works/<id>/trees/<저장소>`) | `project/work-trees.ts` | 앱이 맡길 때, 또는 리드가 옮겨 달라고 한 뒤 다시 시작할 때 `makeTrees` (`work.json`의 `trees`) | `placesOf` | 넣기 `applyTrees`·`branchTrees`, 맞추기 `freshen`·`catchUp`·`settleTrees` | `removeWork` (작업을 지울 때), `tidyTrees` (다 넣고 7일. 다시 시키면 다시 만든다) | 데스크톱 앱(때는 `bridge/entities/lead/copies.ts`, 넣기는 `bridge/features/handover/`) |
| 예약 | 예약 id (`<상태 폴더>/schedules/<id>/schedule.json`) | `project/schedules.ts` | `saveSchedule` (사용자가 앱에서) | `listSchedules`, `readSchedule`, 다음 때는 `dueAt` | 고치기 `saveSchedule`, 켜고 끄기 `switchSchedule`, 때가 되어 맡기기 `takeTurn` → `endTurn`. `takeTurn`은 폴더 잠금 안에서 다음부터 셈할 때(`from`)를 먼저 옮기고 돌려주므로, 앱이 여럿이거나 도중에 꺼져도 같은 때에 두 번 맡기지 않는다 | `removeSchedule`, 한 번뿐인 것은 맡긴 뒤 `endTurn`이 지운다. 맡긴 작업은 남는다 | 데스크톱 앱(화면은 `bridge/features/schedules/index.ts`, 때를 지켜보다 맡기는 것은 창이 없어도 도는 백본의 `due.ts`). 맡긴 작업의 `work.json`에 `schedule`로 예약의 id가 남는다 |
| 남긴 worktree | 경로 (+주인) | `core/worktree.ts` (`retireWorktree`, `retryKeptWorktrees`) | 보존 실패 때 `retireWorktree` | `keptWorktrees`, `msh worktrees` | | `msh worktrees clean` | 멤버, 헤드리스 실행 |
| 헤드리스 실행 시도 | 시도 id (`runs/<노드>/<시도>`) | `core/engine.ts` (시작), `core/exec.ts` (실행·결과 기록) | start 승인 뒤 worktree | 노드의 running·key | 결과 기록(한 잠금) | `retireWorktree` | 워커 |
| 노드 프로세스 | 기록 id (`processes/<id>.json`: 노드, key, pid, 시작 시각) | `core/run-process.ts` | `startProcess` (명령이 시작하기 전) | `isCurrentRun`(`core/node-state.ts`)이 아닌 것 | | `endGroup`(돌리던 워커), `endStrayProcesses`(다음 워커, `msh stop`) | `exec.ts`, `worker.ts`, `stop.ts` |
| 멈춤 | 그래프의 `stop` 이벤트 | `core/stop.ts` | `stopRun`, `pauseRun`(워커가 받은 종료 신호) | `GraphState.stopped`, 노드 하나는 `NodeState.stopped`(사용자가 앱에서 멈췄으면 `stoppedBy`) | | reset, plan. `stoppedBy`는 그 노드의 rerun이나 수정만 | CLI (`msh stop`), 워커, `wait.ts`, 데스크톱 앱 |
| 반영 계획 | 배정 token + 커밋 | `core/worktree.ts` | `planApply` | stage 이벤트의 plan | `installPlan` | `dropPlan` (applied 뒤) | `agent.ts`, `exec.ts` |
| 팀 | 팀 이름 | `core/session.ts` (세션이 걸린 변경), `core/graph-edits.ts` (`editTeam`), `core/patch.ts` (그래프) | `msh team add` (`applyEdits` / `patchGraph`) | 그래프 | `mergeTeams` (검사·수정·세션 이동 한 잠금) | `removeTeam` (살아 있는 세션 검사와 한 잠금) | CLI |
| 안내 명령 | 그래프 이름 (+프로젝트) | `core/commands.ts` (`mshCommand`, 마무리 명령 `finishCommands`) | | | | | 모든 출력·오류·멤버 알림, 서브에이전트 프롬프트 |
| 모델 등급 | `fast`·`default`·`deep` 또는 모델 이름 | `core/model.ts` (`CLIENT_TIERS`, `modelChoice`, 러너 환경 `runnerModelEnv`) | 노드의 `model` | | | | 내장 러너(engine), 클라이언트 커넥터. 헤드리스 러너가 없는 Antigravity의 flash/pro 매핑은 해당 커넥터가 소유한다. |
| 헤드리스 러너 해석 | 러너 이름 | `core/runners.ts` (`resolveNodeRunner`, `resolveRunner`, `routeOf`, `ownerLabel`) | `resolveNodeRunner` | `routeOf`, `runnerName` | | | `engine.ts`, `explain.ts`, `map.ts`, `render.ts` |
| 요약에서 보일 한 줄 | 노드 종류 | `core/headline.ts` (`headlineOf`: 명령은 마지막 줄, 실패한 명령은 까닭을 적은 줄, 에이전트와 승인은 첫 줄. 까닭인지는 `reasonIn`이 정하고 앱의 옆 패널도 쓴다) | | `headlineOf` | | | `agent-output.ts`, `render.ts`, 지도 화면 |
| 헤드리스 실행 결과 해석 | 실행 로그와 종료 코드 | `core/agent-output.ts` (`readAgentResult`) | `readAgentResult` | | | | `exec.ts` |
| 클라이언트 커넥터 | 클라이언트 이름 | 인터페이스와 배정·프롬프트는 `core/client.ts`. `claimForClient`가 노드마다 디스패치와 알림을 만들고 실패 시 이번 호출의 배정을 모두 돌려놓는다. 띄우는 모양, 설치 파일, 알아보는 환경 변수(`envMarkers`)는 커넥터 패키지 (`@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code`). 넘긴 뒤 기다리는 법은 공통 `clientWaitHint`, 다를 때만 커넥터의 `waitHint`(T3 Code: 거절된 위임은 프로젝트·그래프·토큰을 고정한 `releaseCommand`, 자식이 돌면 턴을 끝낸다) | | CLI `connectors.ts` (`connectorFor`, `detectClient`는 커넥터의 `envMarkers`만 CONNECTORS 순서로 본다: T3 Code 안의 에이전트는 Claude Code·Codex 표시도 남기므로 t3code가 먼저). `leadClientOf`는 T3 안쪽 클라이언트를 찾고, 워커와 로컬 멤버 셸은 리드의 클라이언트 표시를 지운다 | | | `msh next --all`, `msh connect` |
| 앱 플러그인 설치 | 커넥터 이름 | 계약은 `core/plugin-setup.ts`(`PluginSetup`). 앱의 명령 이름·목록 모양·설치 순서는 커넥터 패키지의 `plugin-setup.ts`, 명령을 부르고 결과를 확인하는 것은 CLI `setup.ts` | `PluginSetup.install` | `PluginSetup.installed` (앱의 목록 명령. msh가 따로 기록하지 않는다) | | | `msh setup` |
| 스킬 | 자리(저장소, 프로젝트, 개인, 플러그인) + 이름. 내용은 해시(digest) | 어디에 있고 누구에게 보이는지는 `project/skill-places.ts`, 파일을 읽고 해시를 내는 것은 `core/skill-files.ts` | 에이전트는 초안까지(`draftDir`), 저장은 사용자가(`saveDraft`, `writeSkill`) | `listSkills`, `findSkill`, 노드가 쓰는 것은 `skillRefs` | 흩어진 것 모으기 `gatherPlan`, `gather`(`project/skill-moves.ts`). 프로젝트에 넣기 `pickSkill` | mshr는 지우지 않는다. 모으면서 밀려난 것은 `<상태 폴더>/skill-backups/` | `msh skills`, 데스크톱 앱의 Skills. 작업에게 건네는 것은 `handOutSkills`(`engine.ts`, `claimNext`) |
| T3 프로바이더·모델 선택 | provider 인스턴스 id | `@mshr/t3code` `provider.ts` (`selectModel`: 인스턴스 id·기본 모델·추론 강도 옵션·T3 등급표 `TIERS`, 리드 프로바이더 감지). Core `CLIENT_TIERS`에는 넣지 않는다 (러너 이름으로도 찾는 표라 같은 이름의 사용자 러너에 번진다) | `selectModel` | | | | T3 커넥터(`delegate_task` target), `@mshr/term-t3code` |
| 잠금 | 잠금 id | `core/dir-lock.ts` (Store를 통해 획득) | `withLock`, `withTreeLock` | owner.json | | 자기 것만 release, 죽은 것은 reclaim 잠금을 쥔 쪽만 | 모든 기록 |
| 그래프와 판 | 그래프 이름, planId, rev | `core/lifecycle.ts`(계획·워커), `core/journal.ts`(기록), `core/patch.ts`·`core/graph-edits.ts`(수정) | plan | `deriveState` | `patchGraph`(`rev` 확인) | reset | 워커, CLI |
| 적용할 모양 변경과 남은 일 | `Reshape.key` (`expand:<템플릿>:<목록 해시>`, `plan:<노드>:<수정안 해시>`) | `core/reshape.ts` (`nextReshape`, `hasPendingReshape`, `hasPendingWork`), 실패 기록은 `core/state.ts` (`failedReshapes` 맵) | 끝난 계획 노드의 결과, 바뀐 `each.from` 목록 | `nextReshape`, `hasPendingReshape`, `hasPendingWork` | 워커가 `patchGraph`로 적용, 실패는 `reshape-failed` 기록 (처음 펼치기는 템플릿 실패) | 적용됨, 또는 `plan`·`reset`·`patch`가 실패 기록을 지움 | `engine.ts`, `worker.ts`, `wait.ts`, `map.ts`, `render.ts` |
| 워커 소유권 | `worker.pid` (`host`, `pid`, `started`, `id`) | `core/lifecycle.ts` (`requestWorker`, `acquireWorker`, `beginRun`), `core/worker-file.ts` (`claimWorker`, `withWorkerStatus`, `unlockWorker`), `core/worker-owner.ts` (`newWorkerOwner`, `localWorker`) | `acquireWorker` | `workerStatus`, `workerPid` | | `releaseWorker`, `unlockWorker` | CLI (`run`, `plan`, `unlock`), `wait.ts`, 워커 |
| 대기와 신호 | 그래프 이름, `wait.cursor` | `core/wait.ts` (`pollWait`, `waitReason`), `core/cursor.ts`, `core/members.ts` (`orgSignals`) | `pollWait` | `readCursor`, `waitReason` | `writeCursor`, `signals.json` | | CLI (`msh wait`) |
| 사용자 승인 | 물음 id (`ask`) | `core/approval.ts` (`askOrReuse`, `answerApproval`, `pendingApprovals`), 유효 여부는 `core/state.ts` (`asks`) | `askOrReuse` | `pendingApprovals` | `answerApproval` | 위쪽 재실행, 물은 뒤 바뀐 파일, rerun, 새 계획 | `engine.ts`, `explain.ts`, `wait.ts`, CLI |
| 낡은 확인 (본 뒤에 파일이 바뀐 검사와 리뷰) | 노드 id + 본 파일의 내용 | `core/outdated.ts` | 맡길 때 `filesToReview` | `outdatedBefore`, `reviewedContents` | | 다시 확인 | `approval.ts`, `approval-files.ts`, `engine.ts` |
| 승인이 미치는 파일 | 승인 노드 id + 물음 id (`runs/<노드>/approved.json`) | `core/approval-files.ts` | `keepApproved` | `approvalBasis`, `holds`, `changedSinceAsked`, `newsSinceLastAsk`, `lapsedApprovals` | `settleApproved`(승인받은 작업이 끝날 때) | 새 물음, 새 계획 | `approval.ts`, `engine.ts`, `exec.ts`, `agent.ts`, `explain.ts` |
| 승인이 미치는 명령 | 승인 노드 id + 답의 출력 해시 | `core/approval-scope.ts` | | `approvalsFor` | | 다시 승인 | `cache-reuse.ts` |
| 화면에서 한 사용자의 답 | 질문 번호 또는 물음 id | `core/user-reply.ts` (`replyAsUser`, `userReplies`) | `replyAsUser` | `userReplies` | | 새 계획 | `wait.ts`, `cli/map-reply.ts` (`msh mcp`, `msh map --serve`) |
| 에이전트끼리의 말 | 말 번호 (`m1`) | `core/talk.ts`, 상태는 `core/message-log.ts` (`MessageLog`) | `sendMessage` | `GraphState.messages`, `readInbox`, `leadMessages`, `briefing` | `answerMessage`, `handBack`, `readInbox`(읽음) | 답, 물어본 배정의 끝, rerun, 새 계획 | `agent.ts`, `client.ts`, `wait.ts`, `resume.ts`, CLI |
| 이어서 일하는 서브에이전트 | 첫 배정의 token | `core/next-step.ts`, 상태는 `core/worker-log.ts` (`WorkerLog`) | 리드의 claim (`claimForClient`) | `GraphState.workers`, `readyForLead` | `takeNextStep` | 이어지지 않은 배정의 끝, `leave`, 새 계획 | `client.ts`, `wait.ts`, CLI `msh done --next` |
| 팀의 경계 (다른 팀의 영역을 고쳤는가) | 노드 id (`runs/<노드>/claim-files.json`) | `core/boundary.ts` | 배정할 때 `snapshotClaim` | `detectTouched` | | | `agent.ts`, `exec.ts`, 알리는 말은 `members.ts`의 `orgSignals` |
| 그래프 파일의 모양 (필드 이름, 값의 형식) | 필드 이름 | `core/graph-schema.ts` | | `isNodeField`, `graphSchema`(편집기가 읽는 `docs/graph.schema.json`). 이름이 가리키는 것이 있는지와 순환은 `core/graph.ts`의 `validateGraph` | | | `graph.ts`, `scripts/bundle.mjs` |
| 끝낸 뒤 고친 산출물 | 노드 id + 캐시 키 | `core/hand-edits.ts` | | `handEdits`(받아들일 수정), `editedSince`(다시 돌 때 알릴 파일) | | 새 시작·배정 | `cache-reuse.ts`, `engine.ts`, `explain.ts`(`editsToTell`, `editsAt`), `doctor.ts` |
| 뒤 노드가 고친 앞 노드의 파일 | 고친 노드 id (`finish`의 `rewrote`, 시작할 때의 내용은 `runs/<노드>/before.json`) | `core/later-edits.ts` | 시작하거나 맡길 때 `noteBefore`, 끝낼 때 `rewroteField` | `withoutLater`(그 변경을 되돌려 본 파일. 노드의 산출물은 `cache-reuse.ts`의 `outputsNow`로 묻는다), `changedByAgents`, `atWork`, `overwritten`, `remadeSince`, `beforeApproved` | | 앞 노드의 새 시작 | `cache-reuse.ts`, `hand-edits.ts`, `approval-files.ts`, `doctor.ts` |
| 오래된 agent 결과 | 캐시 키 + 낸 때(`made`) | 기간은 `core/max-age.ts`, 이어 가는 실행이 쓰는 결과는 `core/state.ts`의 `inUse` | `cachePut` | `overAge` | | 모두 끝난 그래프의 `msh plan`·`msh run` | `cache-reuse.ts` |
| 노드가 낼 결과(JSON)와 그 확인 | 노드의 `result` | `core/result-spec.ts`, 스키마는 `core/result-schema.ts` | | `resultSpec`(낼 쪽에 보이는 글이자 캐시 키), `resultProblem`(받을 수 없는 이유), `schemaError`·`pathProblem`(계획할 때) | | | `agent.ts`, `exec.ts`, `cache-reuse.ts`, `hash.ts`, `graph.ts` |
| 계획 노드의 결과 | 노드 id + 수정안 해시 | `core/planner.ts` | | `planOps`, `unappliedPlanHash` | | | `reshape.ts`(적용), `cache-reuse.ts`, `agent.ts`, `exec.ts` |
| 노드 상태 해석 | 노드 id | `core/node-state.ts` (`isOk`, `isTerminal`, `isDepSatisfied`, `isRequiredFailure`), `core/phase.ts` (`phaseOf`, `NodePhase`, `blockingPaths`) | `deriveState` | `launchable`, `explainNode`, `waitReason`, `phaseOf` | | | `engine.ts`, `explain.ts`, `wait.ts`, `map.ts`, CLI `msh org`, 지도 화면 |
| 실행 지도 화면 | 그래프 이름, `MAP_VIEW_URI` | `core/map.ts` (`buildMapData`가 `MapNode.phase`를 싣는다, `paceOf`는 phase로), `packages/ui/src/page.ts` (`renderMapHtml`, `mapViewHtml`, `isMapViewUri`), `packages/ui/src/contract.ts` (`MAP_DATA_TOOL`, `MapResult`) | `buildMapData` | `paceOf` | | | CLI (`msh map`, `msh mcp`) |
| 실행 목록 | 계획 ID, 그래프 이름 | `core/runs.ts` (`runsOf`, `pastMap`), `core/run-state.ts` (`judgeRun`: 상태와 설명 한 줄, `MapData.state`·`detail`에도 싣는다), `cli/runs.ts` (`createRunsReader`: 최근 프로젝트를 모은다), `ui/src/contract.ts` (`MAP_RUNS_TOOL`, `RunItem`) | `runsOf` | `MapData.state` | | | MCP (`mshr_map_runs`), 지도 화면, 데스크톱 앱 |
| 단계 (의존으로 나눈 층) | 노드 id | `core/layers.ts` (`dependencies`, `layersOf`) | | `RunItem.stages` | | | 지도 화면의 배치, 데스크톱 앱의 목록 |
| 프로젝트 (저장소와 폴더 여러 개) | 프로젝트 id | `project/projects.ts` | `saveProject` | `listProjects`, 일이 속한 프로젝트는 `projectFinder`(그래프로 물을 때는 `projectHere`), 폴더를 등록한 것 모두는 `projectsOf` | `saveProject` | `removeProject`(등록한 폴더와 작업은 남는다) | 데스크톱 앱, 스킬의 자리(`skill-places.ts`) |
| 설정 (다음 일에도 이어지는 기본값) | 층(폴더) + 설정 이름 | `settings/settings.ts` (`ITEMS`: 무엇이 있고 처음 값이 무엇인지). 어느 폴더가 전역이고 어느 폴더가 프로젝트의 것인지는 `packages/desktop/bridge/features/settings/settings.ts` | `choose` | `settingsOf`(뒤의 층이 이긴다), 그 층에서 고른 것만 `chosenIn` | `choose` | `choose(…, null)`, 프로젝트를 지울 때 `dropChoices` | 데스크톱 앱 |
| 컨텍스트 (프로젝트의 모든 작업이 함께 쓰는 폴더. 기억할 것도 그 안의 노트다) | 프로젝트 + 폴더 안의 경로. 노트는 `[[이름]]`으로 부른다 | 파일은 `project/context.ts`, 링크는 `project/links.ts` | `openContext`(프로젝트를 저장할 때), 파일은 누구나 그대로 쓴다 | `filesIn`, `searchContext`, 이어진 곳은 그때마다 읽어서 `backlinksOf`, 그래프로 `projectHere` | `writeText`(그새 바뀌었으면 쓰지 않는다), `renameFile`(링크까지) | `removeFile`. 프로젝트를 지워도 쓴 것이 있으면 남는다 | 에이전트에게 알리는 것은 코어가 `upper.shared`로 묻는다(`engine.ts`, `client.ts`), `msh context`, 데스크톱 앱 |
| 코드보다 앞서간 노트 (컨텍스트에는 적었지만 그 코드는 아직 사용자의 폴더에 없는 것) | 프로젝트 + 작업 id + 컨텍스트 안의 경로 | `project/unapplied.ts`, 코드가 들어갔는지는 `project/work-trees.ts`의 `isApplied` | `noteChanges` | `unappliedIn`, 에이전트에게 하는 말은 `unappliedBrief` | `noteApplied` | `tidyUnapplied`. 작업을 지워도 노트를 고칠 때까지 남는다 | 에이전트에게 알리는 말(`project/brief.ts`), 데스크톱 앱(언제 맞춰 적는지는 `bridge/entities/context/unapplied.ts`) |
| 작업 (앱에서 맡긴 일, 지도 하나) | 작업 id. 그래프 이름은 `@<id>` | `project/works.ts` | `saveWork` | `listWorks`, `readWork`, `workIdOf`, 지도의 자리 `placeOfWork`, 폴더 없이 맡긴 일인지 `isLoose` | `amendWork`(다른 프로젝트로, 이름, 보관, 비용 상한) | | `Store`(기록의 자리), 데스크톱 앱 |
| 연결된 도구(MCP)의 허락 | 물음은 작업 id + 물음 id, 계속 허락한 것은 작업이나 프로젝트 + 도구의 이름 | `project/tool-use.ts` | `askToUse`(에이전트의 훅이 부른다. 답이 올 때까지 기다린다) | `toolAsks`(물은 프로그램이 살아 있는 것만), 프로젝트에서 허락한 것은 `projectTools` | `answerTool`(사용자의 답) | 답을 들으면 물음은 사라진다. `revokeTools`, 작업과 프로젝트를 지울 때 `dropWorkTools`·`dropProjectTools` | 데스크톱 앱(훅은 `bridge/entities/agent/tool-hook.ts`, 부르는 프로그램은 `bridge/entities/lead/ask-tool.ts`), `msh wait`가 리드에게 알리는 말(`upper.askingToUse`) |
| 앱의 백본 (창이 없어도 도는 프로그램) | 상태 폴더. `desktop/backbone.json`의 PID와 시작한 때 | `bridge/main.ts`, 자리와 소켓은 `bridge/lib/gate.ts` | 창이나, 기다리는 예약이 있으면 로그인할 때 macOS가 띄우고(`src/bridge.rs`, `bridge/lib/at-login.ts`) `claim` | 소켓에 `hello` | | 할 일이 없거나 다른 판의 창이 오면 `leave` | 데스크톱 앱의 창 |
| 작업의 리드 | 작업 id | `bridge/entities/lead/leads.ts` (`Leads`) | `start`, 앱 밖에서 하던 일은 `join` | `list` | `say`, `wake`, `begin`, `settle`(끝난 때의 폴더 내용) | `stop`(리드를 끝낸 뒤 그 그래프를 `stopRun`으로 멈춤), 태스크 하나는 `stopTask`와 `rerun` | 데스크톱 앱 |
| 앱에서 본 작업의 상태와 이름 (지도와 리드의 기록을 합쳐 판단한 것. 따로 적어 두지 않는다) | 화면의 열쇠 `keyOf`(폴더 + 그래프 + 지난 계획) | `bridge/entities/work/`: `state.ts`, `title.ts`, `place.ts` | | `stateOf`, `isOver`, `haltOf`, `brokenIn`, `whereIs`, `nameOf`, `workOf`·`leadOf`·`runOf`·`homeOf` | | | 앱의 목록, 지도, 알림, 바로 반영, 내보내기 |

멤버의 배정·대기·유휴 판정은 `canTake`에 멤버 이름을 전달해 자기 질문을 제외한다. `imbalance`는 `session.ts`의 `canMove`로 이동 후보를 거른다. 실제 팀 이동과 같은 기준으로 세션 작업 공간이 대상 팀의 격리 방식과 일치하고 인원 제한(`org.maxPerTeam` 포함)을 충족하는지 확인한다.

남겨 둔 것: 질문을 물은 쪽과 답 노트의 작성자는 이름으로 남긴다 (보여 주기와 "자기 질문에는 답하지 않는다" 규칙). 팀 합치기의 인원 검사는 그래프 수정 전에 한다 (한도 안내일 뿐 배정과 본 트리에 영향이 없다).

## 3. CLI (`msh`)

| 명령 | 하는 일 |
|---|---|
| `msh init` | `.mshr/` 상태 디렉터리 생성 |
| `msh -g <name>` / `msh -C <dir>` | 이름 있는 그래프 선택(`MSHR_GRAPH`) / 프로젝트 폴더 지정(물려받은 환경 무시) |
| `msh plan [file|-] [--replace]` | 그래프 파일 검증 후 현재 그래프로 적재 (기본 `mshr.yaml`) |
| `msh add <id> --run "..." / --agent "..." / --approve "..." [--needs a,b]` | 노드 추가 (`--inputs`, `--outputs`, `--runner`, `--model`, `--web`, `--max-age`, `--team`, `--role`, `--review`, `--retries`, `--fixes`, `--cwd`, `--timeout`, `--fingerprint exit`, `--replace`. 승인 노드는 `--option`, `--recommend`) |
| `msh rm <id>...` | 노드 삭제 (돌던 노드는 프로세스도 끝냄) |
| `msh dep <id> --needs a,b` | 의존 관계 변경 (`--needs ""`로 비우기) |
| `msh rerun <id>... [--note "..."]` | 캐시를 무시하고 다시 실행 (`--note`는 agent 노드에 재시도 피드백 전달) |
| `msh patch [file|-]` | 여러 수정 연산을 검사 후 원자적으로 적용 (기본 stdin) |
| `msh run [--foreground]` | 백그라운드 워커를 띄워 준비된 노드를 즉시 병렬 실행 (`--foreground`는 완료까지 실행) |
| `msh stop [id...]` | 돌던 명령과 헤드리스 agent를 모두 끝내고 그래프를 멈춤 (`msh run`으로 재개). id를 주면 그 노드만 끝내고 실패로 둔다 |
| `msh wait [--timeout 60]` | 에이전트가 나설 일이 생길 때만 반환 (agent 노드 준비, 사용자 승인 필요, 작업자가 보낸 말, 사용자가 지도에서 한 답, 지난 wait 이후 새 실패, 전체 완료, 더 진행할 수 없음, 멈춤, 예산 상한, 조직 신호, 오래 쥔 서브에이전트 배정, 타임아웃) |
| `msh next [id]` | 리드가 직접 수행할 agent 노드 하나를 claim하고 지시문과 상위 결과 요약을 출력 |
| `msh next [id] --client c --json` | 리드 몫으로 준비된 지정 노드 하나(생략하면 다음 노드)를 claim하고 `task.dispatch`에 워커 호출 인자를 반환. 일치하는 노드가 없으면 `task: null` |
| `msh next --all [--client c] [--limit N] [--more N] [--subagent TYPE 또는 fast=F,deep=D,default=A] [--provider ID] [--workflow]` | 리드 몫으로 준비된 agent 노드를 빈 슬롯 수(N)까지 claim하고(생략하면 전부), 노드마다 클라이언트 서브에이전트를 띄울 값(할 일을 꺼내는 짧은 말 포함)을 출력. 서브에이전트가 스스로 `msh done`을 부른다. `--more`는 서브에이전트마다 스스로 더 가져가도 되는 작업 수 |
| `msh setup [client...] [--dry-run]` | 이 컴퓨터에 깔린 앱을 찾아 mshr 플러그인을 설치하거나 최신으로 맞춤. 앱의 명령만 부르고 프로젝트는 건드리지 않는다. 이미 등록된 출처와 사용자가 꺼 둔 상태는 그대로 둔다 |
| `msh skills [list]`, `gather [name...] [--keep shared\|claude-code\|codex] [--accept <code>]`, `draft <name>`, `save <name> [--to personal\|project\|repo] [--accept <code>]` | 이 컴퓨터의 스킬을 보고, 흩어진 것을 `.agents/skills`로 모으고, 새 스킬의 초안을 쓰고 저장한다. `gather`와 `save`는 먼저 무엇을 할지만 보여 주고, 화면에 나온 표시를 `--accept`로 줄 때만 한다. 4절 스킬 참고 |
| `msh context`, `links <name>`, `rename <name> <new name>` | 프로젝트의 에이전트들이 함께 쓰는 폴더의 자리와 쓰는 법, 노트가 이어진 곳, 링크까지 고치는 이름 바꾸기. 읽고 쓰는 것은 파일을 그대로 다룬다 |
| `msh connect [client] [--replace]` | 프로젝트에 클라이언트의 서브에이전트 정의를 쓰고 사용법을 출력. Claude Code·Antigravity 플러그인에는 정의가 이미 들어 있다 (다른 내용의 파일은 `--replace` 없이 덮지 않음) |
| `msh done <id> --claim <token> [--summary "..." \| --file f] [--output file] [--result json \| --result-file f] [--next]` | agent 노드 완료. `--next`는 리드가 허락한 서브에이전트에게 다음 작업을 이어서 준다 (리드가 토큰 없이 맡아 끝낼 때는 `--takeover --plan <id>`) |
| `msh fail <id> --claim <token> [--reason "..." \| --file f]` | agent 노드 실패 (리드 인계는 `--takeover --plan <id>`) |
| `msh approve <id> --ask <ask id> [--option <고른 안>] --answer "..."` / `msh reject <id> --ask <ask id> --reason "..."` | 승인 노드에 사용자의 답을 기록 (`--file f` 가능. 정확한 명령은 `msh status`가 출력) |
| `msh ask lead\|user\|<작업> "..." --claim <token> [--wait \| --hand-back]` | 작업자가 일하는 도중 묻기 |
| `msh tell lead\|all\|<작업> "..." [--claim <token>]` | 답을 기다리지 않고 알리기 (리드는 `--claim` 없이) |
| `msh answer <말 번호> "..." [--claim <token>]` | 질문에 답하기 (리드는 `--claim` 없이) |
| `msh inbox [--claim <token> [--wait]]` | 읽지 않은 말과 지금 진행 중인 작업. `--claim`이 없으면 리드에게 온 말 |
| `msh hand-back <id> --claim <token>` | 답을 기다리지 않고 작업을 돌려놓기 |
| `msh status` | 그래프 전체 한 화면 요약 |
| `msh show <id> [--log]` | 노드 상세, `--log`는 원문 출력 |
| `msh graph` | Mermaid flowchart 출력 (`--json`은 그래프 객체) |
| `msh why <id>` | 노드가 지난번에 왜 돌았는지(또는 캐시를 썼는지), 다음 실행에 다시 돌지 |
| `msh map [--out file\|-] [--open]` | 실행 지도: 그래프, 시도별 시간 막대, 요약·비용을 HTML 한 장으로 |
| `msh export [file]` | 편집·펼치기를 반영한 현재 노드를 YAML로 저장하거나 YAML·JSON으로 출력. 실행 기록인 `templates`와 `planned`는 제외 |
| `msh budget [--usd n] [--runs n] [--clear]` | 헤드리스 agent 실행 상한 보기·바꾸기·지우기 |
| `msh skill [teams\|clients] [--path]` | 에이전트용 스킬(`SKILL.md`)이나 부록 또는 그 파일 경로 출력 |
| `msh map --serve [--open]` | 이 컴퓨터에서만 열리는 실시간 지도. 사용자가 질문과 승인 물음에 바로 답한다. Ctrl-C로 끝낸다 |
| `msh mcp` | stdio 기반 로컬 MCP 서버 실행 (데스크톱 앱 및 실행 지도 화면 제공) |
| `msh projects` | 최근 사용한 프로젝트와 거기서 마지막으로 쓴 그래프 목록 |
| `msh unlock [--corrupt-worker]` | 죽은 잠금·워커 소유권 기록 정리 (`--corrupt-worker`는 손상된 `worker.pid`만 정리) |
| `msh worktree "<까닭>"` | 앱에서 맡긴 일의 리드가 사용자의 폴더 대신 worktree에서 하겠다고 알린다. 차례를 마치면 앱이 만들어 거기서 이어 시킨다 |
| `msh worktrees [clean]` | 보존에 실패해 남긴 worktree 목록 조회 및 `clean`으로 재정리 |
| `msh gc [--dry-run] [--kept] [--days 7]` | 참조 없는 오래된 캐시 항목, 지워진 노드의 실행 폴더, 지난 배정 파일, 남은 임시 파일, 주인 없는 `refs/mshr/clean/*`·`refs/mshr/plans/*`를 정리하고 `git worktree prune` 실행 (`--dry-run`은 목록만, `--kept`는 `refs/mshr/kept/*`도 삭제) |

`msh run`은 실패/막힘 상태를 지우고 그래프 전체를 다시 평가한다. 캐시가 같은 노드를 건너뛰므로, 코드를 고친 뒤 다시 실행하면 바뀐 부분만 돈다. 워커는 실행할 노드가 없으면(agent 노드 대기 포함) 종료하고, `msh done`이 다시 띄운다.

모든 명령은 기본으로 짧은 텍스트를, `--json`으로 기계용 출력을 낸다. `msh wait`의 타임아웃은 에이전트 셸 도구의 제한 시간을 피하기 위한 것이다.

### 수정 연산 (`msh patch`)

```json
[
  { "op": "add", "id": "fix", "node": { "agent": "실패한 테스트 고치기", "needs": ["test"] } },
  { "op": "rewire", "id": "review", "needs": ["fix", "lint"] },
  { "op": "remove", "id": "lint" },
  { "op": "replace", "id": "build", "node": { "run": "pnpm build --strict", "needs": ["install"] } },
  { "op": "rerun", "id": "test" }
]
```

연산 목록 전체를 적용한 결과가 유효할 때만(id 충돌 없음, 사이클 없음) 한 번에 반영한다. 삭제·변경된 노드의 하위만 무효화된다.

## 4. 에이전트 노드 처리

런타임은 LLM API를 직접 부르지 않는다. API 키 설정이 따로 필요 없고 어떤 에이전트에도 붙는다(기본 `host` 모드는 호출한 에이전트에게 넘기고, 헤드리스 러너는 외부 에이전트 CLI를 띄운다).

기본 루프:

1. 에이전트가 그래프를 만들고 `msh plan` → `msh run`.
2. `msh wait`로 대기. 그동안 run 노드는 런타임이 병렬로 돌린다.
3. agent 노드가 준비되면 `msh next`로 받아서 직접 하거나 서브에이전트에 맡긴다. 그 사이에도 다른 run 노드는 계속 돈다.
4. `msh next`가 출력한 `msh done <id> --claim <token>`으로 결과 요약을 남긴다. 하위 노드가 이어서 실행된다.
5. 실패로 깨어나면 `msh show`로 원인을 보고 `msh patch`로 그래프를 고친다.

### 헤드리스 러너 (구현됨)

agent 노드에 `runner`(또는 그래프 기본 `runner`)를 지정하면 msh가 헤드리스 에이전트 CLI를 띄워 병렬로 실행한다. 프리셋은 `claude`(`claude -p --output-format json --permission-mode acceptEdits`, 셸 명령은 아래 소통용 msh 명령만 허용, 모델 환경 변수 반영), `codex`(`codex exec --sandbox workspace-write`, 프로젝트의 `.mshr`에도 쓰기 허용, 모델·추론 강도 환경 변수 반영)이고, 기록이 저장소 밖에 있는 작업(`@<id>`)이면 둘 다 그 폴더(`MSHR_DIR`)를 열어 준다. 그런 작업은 Git 저장소가 아닌 폴더에서도 돌아서, `codex`에는 `--skip-git-repo-check`도 붙인다. 내장 `claude`는 실제로는 한 일을 줄마다 찍는 `stream-json`으로 띄운다(`runners.ts`의 `launchOf`). 마지막 결과 줄만 `log`에 남기고 나머지는 `runs/<node>/steps.jsonl`에 적어, 도는 동안 데스크톱 앱이 읽는다. 뒤 작업과 캐시, 요약이 보는 `log`는 `--output-format json`일 때와 같다. `codex`는 로그인 셸을 끄고(`-c allow_login_shell=false`) 띄운다: 로그인 셸은 `PATH`의 순서를 바꿔 지금 도는 msh 대신 전에 깐 msh를 찾는다. `msh members up`으로 띄우는 `codex`도 같다. `~/.zshenv`는 그래도 읽히므로 거기서 `PATH` 앞에 넣은 msh는 막지 못한다. 폴더를 여는 것과 Git 확인, 찍는 방식, 셸의 종류는 하는 일을 바꾸지 않아 캐시 키에는 넣지 않는다. 노드에 `web: true`가 있으면 둘에게 웹 검색을 연다(`claude`는 `WebSearch`·`WebFetch`, `codex`는 `web_search=live`). 러너는 `MSHR_WEB`(`1` 또는 빈 값)으로 받고, 값은 `runners.ts`의 `webEnv`만 정한다. 데스크톱 앱의 리드는 사용자가 웹을 허락했으면 `MSHR_WEB=1`을, 아니면 빈 값을 물려준다. 노드에 `web`이 없으면 이 값을 따르고, 빈 값이면 노드의 `web: true`도 열지 못한다(`msh plan`이 알린다). 노드의 `web`은 캐시 키에 넣고, 앱이 물려준 값은 넣지 않는다. 데스크톱 앱이 `MSHR_CLAUDE_HOOKS`와 `MSHR_CODEX_HOOKS`를 물려주면 내장 러너는 그 훅을 달고 뜬다: 연결된 도구를 쓰기 전에 사용자에게 묻는 것이고, 하는 일을 바꾸지 않아 캐시 키에는 넣지 않는다. 그래프의 `runners`에서 명령을 덮어쓰거나 새로 정의한다. 프롬프트(지시문, 상위 요약, 재시도 피드백)는 stdin과 `MSHR_PROMPT_FILE`로 전달한다. 에이전트의 답이 요약이 되고(길면 핵심인 첫 줄과 마지막 줄들), `FAILED:` 줄이나 0이 아닌 종료 코드는 실패다. 러너의 로그와 종료 코드는 `agent-output.ts`만 해석한다. 답은 `claude`면 결과 JSON, `codex`면 진행 기록 뒤의 마지막 답에서 읽고, 그 밖의 러너는 출력 전체를 답으로 본다. `claude`의 결과 JSON이 오류를 알리면 종료 코드와 상관없이 그 이유가 요약의 첫 줄(`agent error: ...`)이 된다. 러너별 동시 실행 상한(`max`, 기본 3). `msh rerun <id> --note "..."`는 다음 시도의 프롬프트에 피드백을 붙인다.

노드의 `model`(`fast`·`default`·`deep` 또는 모델 이름)은 러너에 환경 변수로 간다: `MSHR_MODEL_TIER`, `MSHR_MODEL`, `MSHR_REASONING_EFFORT`. 등급은 러너 이름의 등급표(`core/model.ts`)대로 바뀐다: `claude`는 fast→haiku, deep→opus, `codex`는 fast→추론 강도 low, deep→high. 해당 없는 값은 빈 값이라 워커가 물려받은 값이 새지 않는다. Core의 `resolveNodeRunner`는 적용할 러너 이름·명령과 모델 환경 변수를 확정하고, 설정한 동시 실행 상한을 워커에 전달한다. 워커의 실행과 캐시 판정, `msh why`가 이 값을 사용한다. 같은 명령을 쓰더라도 모델 환경이 달라지면 다시 실행한다. 동시 실행 상한만 바뀌면 캐시를 재사용한다.

리드 몫 agent 노드는 리드 클라이언트의 서브에이전트에게 넘길 수도 있다 (`msh next --all --client t3code|claude-code|codex|antigravity [--limit N] [--subagent TYPE 또는 fast=F,deep=D,default=A] [--provider ID] [--workflow]`). 리드가 클라이언트 이름을 붙여 쥐고(`claimClient`), 서브에이전트는 `-C <프로젝트> -g <그래프> done <id> --claim <token>`으로 스스로 끝낸다. 리드는 넘기는 말을 한 글자씩 다시 써야 하므로, `dispatch`에는 할 일 전부가 아니라 작업의 이름과 그것을 꺼내는 명령(`msh task <id> --claim <token>`)만 싣는다(`ClientTask.brief`). 할 일은 배정할 때 `runs/<node>/task-<token>.md`에 적어 두고, 그 배정을 쥔 동안만 내준다. 프로그램이 대신 넘기기도 하는 T3 Code에는 할 일 전부를 싣는다. `msh connect [claude-code|codex|antigravity|t3code]`는 프로젝트에 서브에이전트 정의 파일을 설치해 두고(플러그인을 쓰는 Claude Code 세션에서는 `--subagent mshr:mshr-step` 선택 가능), 그동안 `msh wait`는 idle로 알리지 않는다. 단일 `--subagent <type>`은 모든 노드에 적용한다. 등급별 매핑은 해당 등급, default 항목, 커넥터 기본 선택 순서로 적용한다. T3는 `--provider <id>`로 인스턴스를 고르고 워크플로에서만 `--workflow`로 완전한 `dispatch.selection`을 요청한다. 기한(lease)은 두지 않는다. 서브에이전트가 살아 있는지는 클라이언트만 알기 때문이다. 대신 배정을 쥔 지 10분이 되면, 그 뒤로는 쥔 시간이 두 배가 될 때마다(20분, 40분…) `msh wait`가 `long-claim` 이유로 한 번씩 알리고 배정은 그대로 둔다. 멈춘 서브에이전트의 노드는 리드가 같은 token으로 끝내거나 `release <id> --claim <token>`으로 해당 배정만 돌려놓는다. T3 Code는 스스로 스레드·프로바이더를 관리하는 메타 하네스라서, `t3code` 커넥터는 노드를 T3의 위임 스레드(`delegate_task`)로 넘기고 그래프 상태는 mshr에만 둔다. 자식이 끝나면 T3가 리드 스레드를 깨우므로 리드는 `msh wait` 대신 턴을 끝낸다. 실험 기능으로 리드 없이 T3 워크플로가 같은 일을 하는 드라이버(`msh connect t3code --workflow`, `@mshr/t3code` `workflow.ts`)도 있다: 워크플로 일지에는 회차마다 쥔 노드와 결과만 남고, 그래프 상태와 판단은 여전히 msh가 한다. 드라이버는 같은 대기 응답의 `failedRequired`만 복구 대상으로 안내하고, 돌려줄 때는 회차에서 받은 배정 토큰을 확인한다.

### 스킬

에이전트마다 스킬 폴더가 따로 있어 같은 스킬이 여러 벌로 갈라진다. mshr는 원본을 `.agents/skills` 한 곳에 두고 모두가 그것을 쓰게 하며, 작업마다 필요한 것만 골라 준다.

**어디에 두는가**

| 범위 | 원본 | 쓰이는 곳 |
|---|---|---|
| 저장소 | `<저장소>/.agents/skills/<이름>/` | 그 저장소의 일. Git으로 함께 쓴다 |
| 프로젝트 | `<상태 폴더>/projects/<id>/.agents/skills/<이름>/` | 앱에서 묶은 저장소와 폴더 모두 |
| 개인 | `~/.agents/skills/<이름>/` | 이 사용자의 모든 일 |

- **Claude Code에는 링크를 둔다.** Codex(0.180)는 저장소와 개인의 `.agents/skills`를 읽는다. Claude Code(2.1.358)는 읽지 않지만 `.claude/skills` 안의 폴더 링크는 따라간다. 그래서 `.claude/skills/<이름>`을 원본으로 가는 상대 경로 링크로 만든다. Antigravity는 저장소의 `.agents/skills`를 읽는다. 개인 자리를 읽는지는 아직 실제 앱으로 확인하지 못했다.
- **프로젝트의 스킬은 저장소에 링크하지 않는다.** 이 컴퓨터에서만 맞는 링크가 저장소마다 Git의 변경으로 나타나기 때문이다. 그래서 mshr로 맡긴 일에서만 쓰이고, 사용자가 터미널에서 직접 띄운 에이전트에게는 보이지 않는다. 개인이나 플러그인의 스킬을 프로젝트에 넣으면 사본을 만들지 않고 `<프로젝트>/skills.json`에 이름만 적는다.
- **플러그인과 claude.ai 계정의 스킬은 옮기지 않는다.** 그 앱이 갱신하기 때문이다. `플러그인:스킬`이라는 이름으로 작업에 줄 수는 있다. 플러그인의 훅, MCP 서버, 에이전트 정의는 쓰지 않는다.
- 같은 이름이 여러 곳에 있으면 가까운 것을 쓴다: 저장소, 프로젝트, 같은 프로젝트의 다른 저장소, 개인 순이다. 한 폴더가 여러 프로젝트에 들어 있으면 작업이 속한 프로젝트를 먼저 본다.

**모으기** (`msh skills gather`)

- 사용자가 본 그대로일 때만 한다. 무엇을 옮기고 어디에 링크를 만들지 먼저 보이고, 그 사이 파일이 바뀌었으면 거절한다. 내용이 다른 사본이 있으면 어느 것을 남길지 사용자가 고른다.
- 지우지 않는다. 밀려난 폴더는 `<상태 폴더>/skill-backups/<시각>/`에 남는다. 도중에 실패하면 한 일을 되돌린다.
- 다른 곳으로 가는 링크는 사용자나 다른 도구가 만든 것이므로 건드리지 않는다. 안에 링크가 든 폴더는 옮기지 않는다.

**새 스킬**

- 사용자가 앱에서 직접 쓰거나 에이전트에게 시킨다. 에이전트가 쓴 것은 `<일하는 폴더>/.mshr/skill-drafts/<이름>/`에 초안으로 있고, 사용자가 읽고 저장하기 전에는 어느 에이전트에게도 보이지 않는다.
- 앱에서는 스킬을 고치고 지울 수도 있다(`amendSkill`, `removeSkill`). 원본이 한 벌인 진짜 폴더만, 사용자가 읽은 그 내용일 때만 한다. 지운 폴더는 모을 때처럼 `skill-backups/`에 남는다.
- 헤드리스 작업과 데스크톱 앱의 리드에게서는 `--accept`를 받지 않는다. 사용자가 모르고 스킬이 바뀌는 것을 막는 확인이다. 셸을 마음대로 쓰는 에이전트까지 막는 경계는 아니다.

**작업에 건네기**

노드의 `skills: [이름]`에 적으면 그 작업의 프롬프트에 이름, 설명, `SKILL.md`의 자리가 들어간다. 헤드리스 러너, 리드의 서브에이전트, 팀 멤버가 모두 같은 글을 받는다.

- 클라이언트의 스킬 기능으로 켜고 끄지 않는다. 작업마다 다른 스킬을 켜는 방법이 앱마다 다르거나 없고, 등록한 스킬은 허용 도구를 늘리거나 훅을 달 수 있다. 파일로 읽으면 작업은 자기 러너의 권한 안에서만 따른다. 대신 이미 깔린 스킬은 노드에 적지 않아도 그 에이전트에게 보인다. `skills`는 꼭 읽게 할 것을 정하는 것이지 나머지를 가리는 것이 아니다.
- 그래프 폴더의 `skills/<해시>/<이름>/`에 사본을 둔다. 에이전트는 대개 프로젝트 안만 묻지 않고 읽기 때문이다. 사본은 에이전트가 고칠 수 있으므로 건넬 때마다 해시를 확인하고, 다르면 원본에서 다시 놓는다.
- 내용의 해시가 캐시 키에 들어가 스킬이 바뀌면 그 스킬을 쓰는 노드만 다시 돈다. 이미 내놓은(ready) 노드의 스킬이 그 뒤에 바뀌거나 없어졌으면 다른 내용으로 돌리지 않고 실패로 알린다.
- 없는 스킬을 쓰는 계획과 편집은 시작 전에 거절한다.

### 일하는 도중의 소통

사용자는 리드를 통하거나 지도 화면에서 직접 답하고, 리드와 작업자(서브에이전트, 멤버), 작업자끼리는 msh로 이야기한다. 규칙은 `core/src/talk.ts`, 상태는 `core/src/message-log.ts`가 이벤트(`message`, `answer`, `defer`, `hand-back`, `seen`)에서 계산해 `GraphState.messages`로 둔다.

- 주소는 작업 id이고 신원은 배정 token이다. `lead`, `user`, `all`은 예약된 이름이라 같은 id의 노드보다 먼저 읽는다. token이 없는 말은 리드의 말이다. 멤버 터미널에서는 token을 빠뜨리면 거절한다.
- `ask user`도 리드에게 간다. 리드가 사용자에게 물어 그 답을 전하도록 표시만 다르다. 사용자가 지도 화면에서 먼저 답해도 된다.
- 질문에는 `--context`(하던 일, 막힌 이유, 선택마다 달라지는 것), `--option`, `--recommend`를 붙인다. 답하는 쪽이 작업을 보지 않고도 정할 수 있게 하기 위해서다. 없어도 거절하지 않는다. 사용자가 되물으면 그 말이 답으로 전달되고, 에이전트가 설명을 붙여 다시 묻는다.
- 질문은 물을 때 그 작업을 쥔 배정이 답한다. 그 배정이 없거나 답하지 않고 끝나면 리드의 몫이 된다. 물어본 배정이 끝나면 질문도 닫힌다.
- 답은 질문을 닫는다. 아직 답할 수 없으면 `msh answer <번호> "무엇이 정해져야 하는지" --later`로 알린다(`defer`). 그 말은 물어본 쪽에 한 번 전해지고 질문은 열려 있다. 약속한 쪽이 답하지 않고 끝나면 약속한 말과 함께 리드의 몫이 된다.
- `--later` 없이 약속을 답으로 보내면 msh는 글을 해석해 가려내지 않는다. 대신 자기 질문의 답을 기다리는 동안 다른 작업에게 한 답을 기억했다가, 그 답을 받을 때 함께 보여 준다(`toldMeanwhile`). 답을 받은 쪽에는 더 올 것이 없으니 모자라면 다시 물으라고 안내한다. 열린 질문 없이 `inbox --wait`를 부르면 기다릴 것이 없다고 바로 알린다.
- msh는 일하는 에이전트를 깨울 수 없다. 작업자는 `msh inbox`로 읽고, 읽지 않은 말이나 답하지 않은 질문이 있으면 `msh done`이 한 번 막고 보여 준다 (`closeInbox`). 같은 done을 다시 부르면 끝난다. 시작하지 않은 작업에 보낸 말은 그 작업의 프롬프트에 들어간다.
- 답을 기다리는 `--wait`는 상대가 보낸 질문에도 돌아온다. 그래서 서로 묻고 기다려도 멈추지 않는다.
- 기다릴 수 없으면 `msh hand-back`(또는 `ask --hand-back`)으로 작업을 돌려놓는다. 노드는 `ready`지만 답이 올 때까지 claim되지 않고, 다음 작업자가 질문과 답을 받는다. 자식이 끝나야 리드가 깨어나는 클라이언트(커넥터의 `leadSleeps`, T3 Code)는 리드에게 물을 때 처음부터 이 방식을 쓴다.
- `msh wait`는 리드에게 온 말마다 한 번 `message`로 깨운다. 다른 이유로 먼저 돌아가면 읽지 않은 채로 남긴다. 돌려놓은 질문만 남아 더 진행할 것이 없으면 `idle` 대신 다시 `message`를 돌려준다. 기다리는 질문은 상태 표에 늘 나온다.
- 말은 캐시 키에 들어가지 않는다 (`rerun --note`와 같다). 번호는 계획을 바꿔도 이어져, 지난 계획의 질문에 늦게 온 답이 새 질문에 붙지 않는다.
- `ask --role`은 별개다. 역할을 가진 멤버 누구나 답할 수 있게 질문을 노드로 만든다.
- 헤드리스 러너의 에이전트는 배정 대신 실행의 token으로 말한다. 워커가 `start`에 token을 적고, 지금 그 작업을 하는 쪽인지는 `node-state.ts`의 `activeToken`이 배정과 실행을 함께 판정한다. 결과는 여전히 워커가 기록하므로 이 token으로 `msh done`을 부르면 거절한다.
  - 명령에는 `-C`와 `-g`를 붙이지 않는다. 대상은 워커가 준 `MSHR_ROOT`와 `MSHR_GRAPH`로 정해지고, 그래서 `claude` 프리셋이 `msh ask`처럼 앞부분만으로 다섯 명령(`ask`, `tell`, `answer`, `inbox`, `hand-back`)을 허용할 수 있다. 그래프를 바꾸는 명령은 임의의 셸 명령을 돌리는 길이라 허용하지 않는다. `msh`는 워커와 같은 것을 부르도록 PATH 맨 앞에 둔다.
  - 기다리는 동안에도 러너의 자리(`max`)와 노드의 `timeout`을 쓴다. 오래 걸리면 `hand-back`으로 돌려놓는다. 그 실행은 스스로 끝날 때까지 돌고, 결과는 성공도 실패도 아니며 캐시하지 않는다. 노드는 답이 올 때까지 `pending`에 머물고(`launchable`이 뺀다), 답이 오면 워커가 지난 실행의 마지막 말과 질문, 답을 넣어 새로 시작한다. 실행 횟수와 비용은 예산에 센다. worktree에서 돌았으면 바뀐 파일은 본 트리에 반영하지 않고 커밋으로 남겨 알린다.
  - `msh done`이 없어 읽지 않은 말로 막아 세울 수 없다. 프롬프트가 끝내기 전에 `inbox`를 보게 하고, 그래도 읽지 않고 성공하면 그 말은 리드에게 간다(`missedBy`). 실패했거나 다시 돌면 다음 시도의 프롬프트에 들어간다.
  - 셸을 막은 사용자 러너에서는 명령이 거절된다. 이때는 에이전트가 정할 수 있는 만큼 정하거나 필요한 결정을 적어 실패로 끝내게 안내한다.

### 남은 작업을 스스로 가져가기

준비된 작업이 서브에이전트 자리보다 많으면, 하나가 끝날 때마다 리드가 깨어나 새 서브에이전트를 띄워야 한다. 리드가 허락하면 일을 끝낸 서브에이전트가 남은 작업을 이어서 한다. 허락은 넘길 때 `msh next --all --more <N>`으로 한다. N은 서브에이전트마다 더 해도 되는 작업 수다. 적지 않으면 예전처럼 하나만 하고 끝난다.

- **배정은 리드의 권한으로 남는다.** mshr가 스스로 허락하지 않고, 리드 몫으로 준비된 작업만 준다. 팀, 역할, 러너가 정해진 작업은 그쪽 몫이다. 멤버는 원래 `msh work`로 자기 팀의 작업을 이어서 받고 헤드리스 작업은 워커가 띄우므로, 이 기능은 클라이언트 서브에이전트에게만 있다.
- **에이전트는 이어서 할지만 정한다.** `msh done <id> --claim <token> --next`가 결과를 기록한 뒤 다음 작업의 프롬프트를 출력한다. 새 작업은 token이 다른 별개의 배정이다. 고르는 것은 msh가 한다. 검사에서 되돌아온 자기 작업이 먼저고, 그다음은 그래프 순서다. 맞지 않으면 함께 출력된 `release` 명령으로 돌려놓는다. `msh fail` 뒤에는 이어서 하지 않는다.
- **주지 않는 작업** (`core/next-step.ts`의 `suits`)
  - 자기가 한 작업의 결과를 직접이든 거쳐서든 쓰는 작업. 자기가 만든 것을 스스로 검토하지 않게 한다. 그래프만 보고 판단하므로 노드에 따로 표시할 것이 없다.
  - `model`이 다른 작업. 서브에이전트의 모델은 띄울 때 정해진다.
  - 이전 서브에이전트가 아직 고치고 있을 수 있는 작업(`strayWorkers`). 리드가 먼저 멈춰야 한다.
- 지금 줄 작업이 없으면, 남은 앞 작업이 모두 명령일 때만 60초까지 기다린다. 다른 에이전트나 사용자를 기다려야 하면 바로 끝나게 한다.
- **`msh wait`는 이어서 일하는 서브에이전트를 빈자리로 보지 않는다.** 첫 배정의 token이 그 서브에이전트의 신원이고(`GraphState.workers`), 스스로 가져간 claim에는 `worker`가 붙는다. 다음 작업을 찾는 동안에는 그것이 가져갈 작업 하나로 리드를 깨우지 않는다. 그만두면 `leave`를 기록해 바로 빈자리가 되고, 찾다가 끊기면 75초 뒤에 그렇게 본다.
- 클라이언트 화면에서 서브에이전트의 이름은 처음 맡은 작업이다. 그래서 상태 표, 먼저 멈추라는 안내, 오래 쥔 배정 알림이 `started for <작업>`을 함께 적는다. 리드는 `msh task <id>`로 그 작업을 끝내는 명령을 볼 수 있다.
- 자식이 끝나야 리드가 깨어나는 클라이언트(`leadSleeps`, T3 Code)에서는 `--more`를 거절한다. 자식이 이어서 일하는 동안 준비된 다른 작업을 아무도 넘기지 못하기 때문이다.

### 화면에서 하는 답

사용자는 지도 화면에서 `ask user` 질문에 답하고 승인 물음을 승인하거나 거절할 수 있다. 규칙은 리드가 옮겨 적는 답과 같고(`talk.ts`, `approval.ts`), `core/src/user-reply.ts`의 `replyAsUser`가 이벤트에 `via: "map"`을 남기는 것만 다르다.

- 화면은 보여 주던 프로젝트·그래프·계획과 물음의 id를 함께 보낸다. 그사이 바뀌었으면 기록하지 않는다.
- `via`를 남기는 길은 화면의 도구(`MAP_REPLY_TOOL`)뿐이고 CLI 명령에는 없다. MCP에서는 이 도구를 모델에게 숨긴다(`visibility: ["app"]`). 숨김을 지키는 것은 호스트이고, 같은 컴퓨터의 프로그램은 `events.jsonl`도 쓸 수 있으므로 `via`는 위조를 막는 증명이 아니라 출처 기록이다.
- `msh wait`는 화면에서 온 답을 `reply`로 한 번 알린다. 다른 이유로 돌아갈 때도 결과의 `replies`에 싣는다. 리드가 쉬고 있으면 msh가 깨울 수 없다. MCP 호스트가 `ui/message`를 지원하면 화면이 대화에 사용자의 말로 알리고, 아니면 사용자에게 리드를 이어 가게 하라고 안내한다.
- `msh map --serve`(`cli/src/serve.ts`)는 127.0.0.1에서만 듣고, 그래프 하나만 다룬다. 주소의 `#` 뒤에 실행할 때마다 새로 만드는 열쇠가 있어야 읽고 답한다. Host와 Origin을 확인하고 다른 페이지의 틀 안에서 열리지 않는다. 한 시간 동안 열린 페이지가 없으면 끝난다.

### 조직: 리드, 팀, 역할, 멤버 (구현됨)

큰 작업은 조직처럼 나눈다. mshr는 판단하지 않고, 신호와 안전장치만 제공한다.

| 개념 | 의미 |
|---|---|
| 리드 | 호스트 에이전트(또는 사람). 그래프를 짜고, 작업 규모를 보고 조직을 정하고, 노드를 배정하고, 신호에 대응한다. |
| 팀 (수직) | 프로덕트/기능 단위. `owns`로 책임 파일 영역을 정하고, 배정된 노드를 끝까지 맡는다. 팀끼리 `owns`는 겹칠 수 없다. |
| 역할 (수평) | frontend, backend 같은 직무. 노드의 `role`과 멤버의 역할이 맞아야 맡는다. |
| 멤버 | 팀 하나, 역할 하나 이상을 가진 대화형 에이전트 세션. `msh work --as <name>`로 자기 노드를 받는다. |

```yaml
teams:
  checkout: { owns: ["src/checkout/**"] }
  search:   { owns: ["src/search/**"], runner: claude }   # 이 팀은 헤드리스로
org: { maxMembers: 6, maxPerTeam: 2 }
nodes:
  cart-api: { agent: "...", team: checkout, role: backend }
```

명령: `msh team add/rm/merge`, `msh assign <node> --team t [--role r] | --lead`, `msh members up --team t --role r [-n] [--agent cmd] [--term tmux]`, `msh members down`, `msh move <member> --team t`(작업 중이면 끝난 뒤), `msh org`, `msh work`, `msh task`, `msh release`.

리드를 깨우는 신호(`msh wait`가 `org` 이유로 반환, 같은 신호는 한 번만):
- 팀에 준비된 노드가 있는데 맡을 멤버(역할)가 없음
- 한 팀은 대기 노드가 쌓였는데 다른 팀 멤버는 놂
- 팀 노드가 다른 팀 `owns` 영역 파일을 바꿈 (claim 이후 바뀐 파일을 git과 수정 시각으로 찾고, 같은 시간에 일하던 팀의 자기 영역 변경은 제외)
- 멤버 화면에 사람이 답할 확인 창이 뜸 (폴더 신뢰, 권한 확인)
- 팀이 없는 agent 노드가 준비됨 (`agent` 이유)
- 질문(`msh ask`)을 아무도 안 가져감: 답할 멤버가 모두 바빠 1분이 넘었거나, 답할 멤버가 모두 자기 질문의 답을 `--wait`로 기다리는 교착(바로 알림). 리드가 `msh next ask-N`으로 직접 답한다.

쏠림 신호는 옮겨 와서 그 노드를 실제로 맡을 수 있는(역할이 맞는) 멤버만 놀고 있는 멤버로 꼽는다. 멤버 배정을 완료할 때는 `finish`를 기록한 그래프 잠금 안에서 경계 위반을 확인하고 `touched`를 기록한다. 같은 폴더에서 일할 때는 claim 시점에 이미 바뀌어 있던 파일을 적어 두고(`claim-files.json`) 그 뒤 바뀐 파일만 노드의 변경으로 센다. 같은 시간에 일하던 팀의 자기 영역 변경과는 구별할 수 없어 그런 경우는 알리지 않는다(놓칠 수는 있어도 엉뚱한 노드를 짚지는 않는다). 정확히 잡으려면 `isolation: worktree`.

안전장치: 살아 있는 멤버가 있는 팀은 `msh team rm`이 거부한다. `msh team merge a --into b`는 a의 `owns`를 b에 더하고 a의 노드와 멤버를 b로 옮긴 뒤 a를 지운다. 진행 중인 claim은 풀지 않는다(멤버와 노드가 같이 옮겨 가므로). 합친 팀의 멤버 수가 `maxPerTeam`을 넘으면 거부한다.

신호 전 구간 시험: `node scripts/signals-e2e.mjs [--worktree]`는 tmux에 각본 멤버(`scripts/fake-member.mjs`, LLM 없음)를 띄우고 스크립트가 리드를 맡아, `msh wait`가 멤버 없음, 질문 교착, 쏠림, (worktree면) 경계 신호로 깨어나고 리드의 대응으로 그래프가 끝나는지 확인한다.

역할을 넘는 일: `role`만 있고 `team`이 없는 노드는 그 역할을 가진 아무 팀 멤버가 맡는다. `review: <role>`은 다른 팀의 그 역할 멤버가 하는 `<id>-review` 노드를 붙인다. `msh note --role r`은 역할 노트(작업 지시에 붙음), `msh ask --role r --wait`는 다른 팀 같은 역할에게 묻는 질문 노드다. 긴 글은 `--file`로 넘긴다(셸 인자에 `>`나 따옴표가 들어가면 멤버 에이전트가 권한 확인에서 멈춘다).

팀에 남은 일이 없는 멤버는 `msh org`에만 보이고 리드를 깨우지 않는다 (기다리는 멤버는 비용이 거의 없고, 옮겨서 도움이 되는 경우는 위 불균형 신호가 알린다).

멤버 관리: 터미널 어댑터로 띄운 멤버는 주기적으로 살아 있는지 확인해 죽으면 노드를 풀고, 일이 있는데 놀고 있으면 한 줄 안내를 입력해 깨운다.

### 작업 공간 분리

`org.isolation: worktree`(팀별로 `isolation`도 가능)면 멤버와 헤드리스 agent 노드가 각자 git worktree(프로젝트 밖 캐시 폴더)에서 일한다. 작업을 받을 때 본 트리 작업 디렉터리의 지금 내용(커밋 안 된 것 포함, 임시 인덱스로 스냅숏)으로 맞추고, 끝나면 그 기준 이후 변경만 임시 인덱스에서 `git apply --cached`로 반영 전후 트리를 만든 뒤 `git read-tree -m -u`로 본 트리에 한 번에 설치한다. 충돌하면 아무것도 적용하지 않고 노드를 실패로 두며, 변경은 커밋으로 남겨 둔다.

멤버의 반영은 배정의 일부로 저널을 남긴다: 검증(worktree를 커밋하고 선언한 산출물이 그 안에 있는지, 기록 없음) → 계획 → stage(반영 예정 커밋과 계획) → 설치 → applied(체크포인트) → finish. 파일을 쓰는 일은 Git에 맡긴다. 계획(`worktree.ts`의 `planApply`)은 바뀌는 경로만 담은 임시 인덱스에 본 트리의 지금 상태를 넣어 트리(before)를 만들고, 패치를 `git apply --cached`로 얹은 트리(after)를 만든다. 설치(`installPlan`)는 지금 상태를 다시 트리(cur)로 만들어 경로마다 before나 after인지 확인하고 `git read-tree -m -u cur after`로 바꾼다. 그래서 설치는 몇 번을 다시 해도 같고, 처음 반영과 복구가 같은 길을 쓴다. 경로는 `-z`로 원래 이름을 읽는다. 멤버가 더 고친 뒤 다시 done하면 체크포인트 이후 변경만 반영한다. 사용자의 HEAD, 인덱스, 브랜치는 건드리지 않는다. 바뀐 파일을 정확히 알기 때문에 경계 신호도 추정 없이 낸다. `org.share`(기본 `node_modules`)는 worktree에 링크한다.

### 여러 그래프

`msh plan <file> -g <name>`으로 이름 있는 그래프를 나란히 둔다. 그래프 이름은 경로 구분자(`/`, `\`), `.`, `..`, 제어 문자가 없는 단일 이름만 허용한다. 상태는 `.mshr/graphs/<name>/`에 따로 있고, 명령은 `msh -g <name> ...` 또는 `MSHR_GRAPH`로 고른다. 다른 파일에서 온 그래프를 덮어쓰는 plan은 `--replace` 없이는 거부한다.

### 터미널 어댑터

`TerminalAdapter`(spawn, send, read, alive, close, 선택적으로 status). tmux 내장. cmux(macOS, 실험적), herdr(macOS·Linux), orca(데스크톱), T3 Code(스레드)는 `@mshr/term-<name>` 패키지로 CLI와 함께 배포된다. 그 밖의 터미널은 같은 이름 규칙의 패키지나 `--term ./adapter.mjs`(기본 내보내기) 모듈로 붙인다.

`status()`는 터미널이나 앱이 세션 상태를 직접 알려 줄 때만 구현한다: working(턴 진행 중, 깨우지 않음), idle, waiting(사람의 답을 기다림, `msh org`에 보임), exited(죽은 멤버로 처리). herdr는 프로그램이 보고한 상태, T3 Code는 스레드 상태를 쓴다. 없거나 undefined면 msh는 alive()와 화면 끝의 프롬프트로 짐작한다.

## 5. 캐시

```
cache_key = hash(노드 정의, inputs 파일 내용 해시, 상위 노드 출력 해시)
```

- 필수 JSON 결과 설명과 planner 여부는 프롬프트·완료 검증과 같은 의미로 키에 반영한다. 키 형식 v2는 노드 ID, questionId, report, fingerprint를 포함한다. 이전 형식의 캐시는 한 번 다시 계산한다. 선택 노드 실패와 건너뜀은 상태와 요약으로 구분하며, 종료 코드만 비교하는 설정에서는 그 규칙을 유지한다. planner 캐시는 현재 그래프에 이미 반영된 수정안이거나 지금도 적용할 수 있는 수정안일 때 재사용한다.
- `reviewOf` 자동 리뷰는 `core/review-target.ts`에서 구현 노드 ID, Git HEAD, 인덱스와 스테이징 변경, 수정 파일과 추적 전 파일의 내용·실행 비트·링크 대상을 키에 더한다. 인덱스 목록을 읽고 변경된 파일만 열며 `.mshr/`와 Git이 무시하는 미추적 파일은 제외한다. 프로젝트 전체가 대상이므로 다른 작업의 수정도 재검토를 유발할 수 있다. 구현 노드에 선언된 `outputs`는 Git에서 무시한 파일까지 현재 내용을 따로 해시한다. 파일이 하나도 없거나 읽을 수 없으면 캐시하지 않는다.
- 검토 대상을 특정할 수 없는 경우와 격리된 작업 공간에서의 리뷰는 캐시를 재사용하지 않는다. 같은 작업 공간에서는 적중 확정과 성공 저장 시점에도 키를 대조한다. 외부 편집기를 잠그지는 않는다.
- 호스트 작업은 배정 전에 캐시를 조회하므로 Claude Code, Codex, Antigravity, T3 Code가 같은 캐시를 공유한다. 역할 메모를 바꾼 뒤 이미 끝난 리뷰에 새 지침을 적용하려면 해당 노드를 명시적으로 다시 실행한다.
- 키가 같은 성공 결과가 있으면 실행하지 않고 `cached`로 표시한다.
- 상위 출력 해시와 하위 노드의 나머지 키 재료가 모두 같을 때 재사용한다.
- run 노드의 출력 해시는 종료 코드 + stdout/stderr 기준(`fingerprint: exit`면 종료 코드만). 기본 로그 방식에서 report를 지정하면 선택한 요약도 반영한다. 결과(`result`)가 있으면 그것도 넣는다.
- run 노드가 도는 동안 `inputs`에 걸리는 파일이 바뀌면(바꿨다가 되돌린 것도 포함) 성공은 기록하되 캐시하지 않고, 요약에 바뀐 파일을 적는다. 시작할 때의 내용으로 만든 키에 다른 내용의 결과가 붙지 않게 하기 위해서다. 노드가 스스로 쓰는 `outputs`는 뺀다. 판정은 `core/input-watch.ts`가 한다. agent 노드는 자기 입력을 직접 고칠 수 있어 이 검사를 하지 않는다.
- 명령이 받는 환경은 `core/run-env.ts`가 정하고 실행과 캐시 키가 함께 쓴다. `envInputs`에 적은 변수는 값의 해시가 키에 들어간다. 워커가 이미 돌고 있으면 새 `msh run`을 부른 셸이 아니라 워커가 시작할 때 받은 환경을 쓴다. `msh plan`은 캐시하는 명령이 `$이름`으로 읽는데 `envInputs`에도 `env`에도 없는 변수를 알려 준다. 스크립트가 안에서 읽는 변수는 찾지 못한다.
- run 노드는 `inputs`를 선언했을 때와 승인받은 일일 때(위 "사용자 승인")만 캐시한다. `rerun`은 그 노드의 캐시를 무시한다.
- agent 노드는 `msh done`에 넘긴 요약/출력이 출력 해시가 된다. `outputs`를 선언하지 않았으면 Git으로 본 작업 파일의 상태(`hash.ts` `workFingerprint`)도 넣는다. 다시 실행한 결과의 요약이 같아도 파일이 달라졌으면 바로 아래 리뷰가 다시 돈다. 노드의 `cwd`가 프로젝트 밖이면 그 작업 트리도 본다. Git 상태를 읽을 수 없으면 매번 다르다고 본다. agent 노드는 `inputs` 없이도 캐시되므로, 지시문이 근거로 삼는 파일(명세, 브리프)은 `inputs`에 적어야 그 파일이 바뀔 때 다시 돈다. `msh plan`이 "per SPEC.md"처럼 읽으라는 파일이 `inputs`에 없으면 알려 준다.
- agent 노드에 `maxAge`(`30m`, `12h`, `7d`)가 있으면 키가 같아도 그보다 오래된 결과는 새 실행에서 쓰지 않는다. 웹 조사처럼 지시문과 파일이 그대로여도 답이 달라지는 일에 쓴다. 새 실행은 모두 끝난 그래프(optional 노드의 실패는 끝난 것으로 본다)에서 부른 `msh plan`이나 `msh run`이다. 아직 끝나지 않은 실행이 낸 결과와 이미 쓰기로 한 결과(`deriveState`의 `inUse`)는 아무리 오래됐어도 그대로 쓴다: 멈췄거나 실패한 실행을 이어 갈 때, 도는 중에 `msh run`을 다시 부를 때 같은 조사를 되풀이하지 않게. 끝난 그래프에 노드를 더하거나 `rerun`하는 것도 그 실행을 잇는 것으로 본다. 결과를 낸 때는 캐시 항목의 `made`에 적고, 없는 옛 항목은 파일을 쓴 때로 본다. `maxAge`는 키에 넣지 않아 나중에 더해도 이미 있는 결과에 바로 적용된다. 승인받은 명령이 저절로 되풀이되지 않도록 run 노드는 받지 않는다. 기간을 견주는 것은 `core/max-age.ts`의 `overAge`뿐이다.
- `outputs`(산출물 파일 glob)를 선언하면: 성공했는데 걸리는 파일이 없으면 실패로 보고, 파일 내용 해시를 출력 해시에 넣어 로그가 같아도 산출물이 바뀌면 아래 노드가 다시 돌고, 캐시 적중이어도 지금 파일이 그때와 다르거나 지워졌으면 다시 실행한다(agent 노드에서 고친 파일은 아래처럼 다룬다). 캐시는 산출물 자체를 저장하거나 되살리지 않는다(빌드 시스템의 원격 캐시와 다른 점).
- 아래 노드가 위 노드의 `outputs`를 고치는 그래프(초안 쓰기 → 다듬기, 코드 생성 → 손보기)에서는, 아래 노드가 고친 것을 위 노드가 바뀐 것으로 보지 않는다(`core/later-edits.ts`). 그렇게 보면 고치는 일을 `msh run`마다 새로 하거나, 위의 명령이 파일을 다시 만들어 고친 내용을 지운다.
  - 노드를 시작할 때와 끝낼 때 위 노드들의 `outputs`를 견줘, 바꾼 파일과 앞뒤 해시를 `finish`의 `rewrote`에 적는다. 위 노드의 파일을 견줄 때는 그 노드가 마지막으로 시작한 뒤의 `rewrote`를 나중 것부터 되돌려 본다. 지금 내용이 적어 둔 것과 다르면 그 뒤에 다른 누가 고친 것이라 되돌리지 않는다.
  - 누가 고쳤는지는 파일 내용만으로 알 수 없다. `outputs`를 적은 노드는 거기 적은 파일만, 적지 않은 agent 노드는 도는 동안 바뀐 것을 모두 그 노드가 고친 것으로 본다. agent 노드가 적지 않은 파일이 도는 동안 바뀐 것도 기록은 남기고, 아래의 "다시 만들지 않는" 판단에만 쓴다. `outputs`를 적지 않은 명령과 리뷰는 고치는 일로 보지 않는다. 나란히 돈 다른 갈래도 같은 변경을 적었으면 `outputs`에 적은 쪽의 것으로만 본다.
  - agent 노드의 `inputs`도 자기와 아래 노드가 고치기 전의 내용으로 키를 만든다. 명령의 `inputs`는 검사가 읽는 것일 수 있어 늘 지금 내용을 본다. 그래서 고치는 노드 앞의 검사는 고친 뒤에 한 번 다시 돌고, 그 출력이 달라지면 고치는 노드도 한 번 더 돈다.
  - 고친 노드가 `outputs`에 적은 파일을 그 뒤에 사람이 고쳤으면 그 노드의 결과를 고친 것으로 받아들인다(바로 아래 규칙). 위 노드나 고치는 노드를 다시 돌리지 않고 그 아래만 돈다. 고치는 노드가 같은 파일을 `inputs`에도 적었을 때도 같다: 위 노드가 만든 파일이면 그 수정은 입력이 아니라 결과가 바뀐 것이다. 만드는 위 노드가 없으면 전처럼 입력이 바뀐 것이라 다시 돈다.
  - 위가 명령이어도, 아래 agent 노드가 일하는 동안 바뀐 파일에 기록되지 않은 수정이 있으면 명령으로 다시 만들지 않는다. 에이전트와 사람이 한 일은 되찾을 수 없기 때문이다. agent 노드의 산출물처럼 고친 내용을 결과로 받아들이고, 고치는 노드가 `outputs`에 적지 않았으면 그 노드가 고친 내용 위에서 한 번 더 돈다. 명령의 `inputs`나 정의가 바뀌었거나, `inputs`가 없거나, `rerun`했으면 명령이 파일을 새로 만든다.
  - 지금 일하고 있는 노드(`atWork`)가 여기까지 바꾼 것도 그 노드가 고친 것으로 본다. 도는 중에 `msh run`을 다시 불러도 위의 명령이 파일을 다시 만들거나 맡긴 작업을 거두지 않는다.
  - 위 노드가 다시 돌아 파일을 새로 만들었으면, 캐시가 맞아도 고치는 일을 다시 한다(`overwritten`). 고치는 노드가 어차피 다시 돌 때(지시문이 바뀌었거나 실패했을 때) 위가 명령이고 그 파일에 사람이 고친 것이 없으면, 명령부터 다시 돌려 깨끗한 파일에서 고친다.
  - 승인받은 뒤의 작업이 승인 앞의 `outputs`를 고쳐도 다시 묻지 않는다.
- agent 노드가 끝낸 뒤 `outputs` 파일을 사람이나 다른 작업이 고쳤으면 다시 돌리지 않고 고친 내용을 그 노드의 결과로 받아들인다(`core/hand-edits.ts`). 에이전트는 같은 파일을 다시 만들지 않으므로 다시 돌리면 고친 내용을 되찾을 수 없다. 출력 해시에 고친 내용이 들어가 아래 노드는 한 번 다시 돌고, 요약에 고친 파일이 붙는다. 그 노드의 마지막 기록이 같은 키의 성공일 때만 그렇게 본다. 그 뒤에 시작하거나 맡긴 적이 있으면 실패한 시도가 반쯤 쓴 파일일 수 있고, 키가 다르면 다른 입력으로 만든 파일이라 다시 실행한다. 만든 파일이 하나라도 없어졌을 때도 다시 실행한다. `rerun`이나 바뀐 입력 때문에 다시 돌 때는 고쳐진 파일을 `runs/<node>/key.json`의 `edited`에 적고, 프롬프트와 `msh task`에서 그 내용을 지키라고 알린다.
- 캐시를 쓸지 정할 때 그 이유(첫 실행, 바뀐 입력 파일, 바뀐 상위 출력, rerun, inputs 없음, 다시 승인함, 산출물 바뀜, 기간 지남)를 `runs/<node>/key.json`에 적어 두고 `msh why`가 보여 준다.

## 5b. 비용 상한

그래프의 `budget: { usd, agentRuns }`는 msh가 띄우는 헤드리스 agent 실행의 합계 상한이다(마지막 plan 이후, 재시도와 자동 돌려보내기 포함, 캐시는 세지 않음). 닿으면 돌고 있는 실행은 끝까지 가고 새 agent 실행만 멈춘다. `budget` 이벤트가 남고 `msh wait`가 `budget` 이유로 리드를 깨운다. 리드는 `msh budget --usd n`으로 올리거나 멈춘다. run 노드와 호스트·대화형 멤버의 노드는 막지 않는다(비용을 msh가 알 수 없다). `usd`는 비용을 알려 주는 러너(`claude -p`의 JSON 출력)에서만 센다.

## 6. 상태 저장

프로젝트 루트의 `.mshr/` 아래에 둔다. `Store`가 상태 폴더를 만들 때와 계획을 기록할 때 `.mshr/.gitignore`(`*`)가 없으면 만들어, 로그와 캐시가 `git add -A`에 들어가지 않게 한다. 이미 있는 파일은 덮어쓰지 않으므로 상태를 커밋하려면 이 파일의 내용을 바꾸면 된다. 이미 git이 추적하는 파일에는 효과가 없다.

```
.mshr/
  .gitignore               상태 전체를 git에서 뺀다 (`*`)
  graph.json               plan·patch 뒤 갱신하는 그래프 사본
  events.jsonl             모든 상태 변화의 추가 전용 로그 (재개와 디버깅의 근거)
  runs/<node>/             노드별 출력(log), 내장 claude가 한 일(steps.jsonl, 캐시에서 되돌리면 없다), 프롬프트, 결과, 캐시 판단 이유(key.json), 시작할 때 본 앞 노드의 파일(before.json), claim-files.json, _member-<name>/boot.md
  cache/<hash>.{json,log}  콘텐츠 주소 캐시 항목과 저장된 로그 (참조 없는 오래된 항목은 msh gc가 지운다)
  tmp/                     Git 임시 인덱스(index-*)와 멤버 임시 메모 파일
  graphs/<name>/           이름 있는 그래프별 상태 (같은 구조)
  members.json             팀 멤버 세션 정보
  notes/                   역할별 공유 노트
  signals.json             이미 알린 조직 신호와 마지막 확인 시각
  wait.cursor              msh wait의 마지막 확인 이벤트 위치
  kept-worktrees.json      보존에 실패해 남긴 worktree 목록
  bin/msh                  멤버 터미널 PATH에 올리는 msh shim
  processes/               지금 돌고 있는 노드 프로세스 기록 (끝나면 지운다)
  worker.pid               워커 소유권 JSON (pid, host, id, started)
  graph.lock/              그래프 수정 잠금 (msh 프로세스끼리). 안에 소유자(pid, 호스트, 잠금 id)를 적는다
  tree.lock/               본 트리 쓰기 잠금 (저장소에 하나, 이름 있는 그래프들이 함께 쓴다)
  map.html                 msh map이 쓰는 실행 지도
```

DB 없이 파일만 쓴다. 워커가 죽어도 `events.jsonl`로 상태를 복원하고 `msh run`으로 이어 간다. 사용자별 최근 프로젝트는 `$MSHR_STATE_DIR`(없으면 `$XDG_STATE_HOME/mshr`, 기본 `~/.local/state/mshr/`) 아래의 `projects.json`에 저장한다.

### 프로젝트와 작업

데스크톱 앱은 일을 프로젝트 > 작업(지도 하나) > 태스크(노드)로 나눈다. 프로젝트와 작업은 상태 폴더에 나란히 있고, 저장소의 파일은 건드리지 않는다. 저장소의 `.mshr/`에 있는 그래프는 그대로 두고 함께 보인다.

```
<상태 폴더>/
  settings.json                모든 프로젝트의 설정 (언어, 새 일의 기본값)
  projects/<id>/settings.json  이 프로젝트에서 따로 고른 설정
  projects/<id>/project.json   이름, 등록한 폴더와 폴더마다의 준비 명령, 만든 시각
  projects/<id>/.agents/skills, skills.json   프로젝트의 스킬
  works/<id>/work.json         속한 프로젝트, 사용자가 지은 이름, 보관 표시, 일하는 폴더, 맡긴 말과 시각, worktree, 어디서 고칠지 리드가 정하는지(`apart`), 비용 상한
  works/<id>/trees/<저장소>/    이 작업이 고치는 worktree
  works/<id>/worktree-ask.json  worktree로 옮겨 달라는 리드의 부탁. 옮기면 지운다
  works/<id>/files/            요청이나 말에 붙인 그림과 파일
  works/<id>/lead.json(l)      리드 에이전트와 그 기록
  works/<id>/setup.log         준비 명령이 찍은 것
  works/<id>/graph.yaml        리드가 쓴 그래프
  works/<id>/kept/             Git 저장소가 아닌 폴더의 내용 (맡길 때와 지금을 견준다)
  works/<id>/results/          폴더 없이 맡긴 일의 일하는 폴더. 만든 것이 여기 남는다
  works/<id>/events.jsonl …    `.mshr/` 안과 같은 모양의 기록
```

- **소속은 `work.json`의 `project` 하나다.** 프로젝트는 자기 작업을 적지 않고, 도는 에이전트에게 프로젝트를 정해 넘기지도 않는다. 그래서 도는 중에도 이 값만 바꾸면 옮겨진다. 값이 없거나 그 프로젝트가 지워졌으면 일하는 폴더를 등록한 프로젝트로 본다. 연결된 worktree는 본 폴더를 등록한 프로젝트에 속한다.
- **작업은 그래프 이름 `@<id>`로 부른다.** `Store`가 위층에 물어 이 이름을 `works/<id>/`로 푼다. 어디서 부르든 그 작업의 첫 폴더(worktree가 있으면 그 안의 같은 자리)에서 일하므로 `msh -g @<id>`에는 `-C`가 필요 없다. 잠금은 둘로 나뉜다: 그래프 잠금은 작업의 폴더에, 본 트리 잠금은 저장소의 `.mshr/`에 있어 같은 저장소의 다른 그래프와 함께 쓴다.
- **일하는 폴더(`root`)와 기록의 폴더(`dir`)가 다르다.** 기록의 경로는 늘 `Store.dir`에서 만든다. 헤드리스 에이전트는 이 폴더를 `MSHR_DIR`로 받는다.
- **폴더 없이 맡긴 일도 일하는 폴더가 하나 있다.** 앱이 `works/<id>/results/`를 만들어 `folders`에 적는다. 그래서 msh와 에이전트에게는 다른 작업과 같다. 앱만 이것을 알아보고(`lead-file.ts`의 `isLoose`) 폴더의 이름을 보이지 않으며, 결과를 사용자가 고른 곳에 복사하게 한다(`save.ts`).
- **앱 밖에서 만든 지도는 옮기지 않고 가리킨다.** 다른 프로젝트로 옮기거나 앱에서 이어 할 때만 `graph: { root, name }`을 적은 작업을 만든다. 터미널에서 돌리던 에이전트는 같은 자리를 계속 쓴다.
- **작업은 저장소마다 worktree를 하나 두고 거기서 고칠 수 있다.** 앱에서는 기본으로 리드가 정한다. `org.isolation`의 worktree가 태스크 하나를 본 트리에서 떼어 놓는 것이라면, 이것은 작업 하나를 통째로 사용자의 폴더에서 떼어 놓는다. 그래서 그래프에게는 이 worktree가 본 트리다(`Store.root`). `work.json`의 `folders`는 맡긴 폴더 그대로이고, 일하는 자리는 `placesOf`가 `trees`를 보고 정한다.
  - 리드가 정하는 일(`apart: "auto"`)은 사용자의 폴더에서 시작한다. 도는 에이전트의 자리는 바꿀 수 없으므로, 리드는 `msh worktree`로 부탁만 적고(`project/worktree-ask.ts`) 차례를 마친다. 앱이 worktree를 만든 뒤 같은 대화를 그 안에서 이어 간다. 기록은 `works/<id>/`에 있어 계획은 그대로다. 태스크가 돌고 있으면 사용자의 폴더에 쓰고 있을 수 있어 거절한다. 규칙으로 정하지 않고 리드에게 맡긴 것은 일의 크기를 시작 전에 아는 것이 리드뿐이기 때문이고, 앱은 리드가 모르는 것(커밋하지 않은 파일, 같은 폴더에서 도는 다른 일)만 알린다.
  - 원래 폴더의 지금 내용(`treeOf`: 커밋하지 않은 수정까지)에서 시작한다. 넣을 때는 마지막으로 맞춘 내용(`synced`), 원래 폴더의 지금 내용, worktree의 지금 내용을 `git merge-tree`로 합치고, 결과는 멤버의 반영과 같은 길(`planApply` → `installPlan`)로 쓴다. 겹치는 파일이 하나라도 있으면 어느 저장소에도 쓰지 않는다.
  - 그때 "합치기"를 고르면 합친 결과를 충돌 표시와 함께 worktree에 쓰고 `synced`를 원래 폴더의 내용으로 옮긴 뒤, 리드에게 풀게 한다. 그 뒤로는 겹치지 않으므로 그대로 넣을 수 있다.
  - 브랜치로 넣으면 원래 폴더에는 없으므로 `synced`를 옮기지 않고 `branch`에 적는다.
  - 풀 리퀘스트로 올리면 `pull`에 주소와 거기까지 올린 내용을 적는다. 더 고친 것은 GitHub에 있는 브랜치의 끝 위에 커밋으로 쌓는다(`commitOnto`). 사용자가 꺼내 둔 브랜치는 옮기지 않는다.
  - 다시 시작할 때 넣지 않은 것이 없으면 원래 폴더의 지금 내용과 커밋에서 시작한다. 한 작업의 worktree를 만지는 일은 `bridge/entities/lead/leads.ts`의 `Leads`가 차례로 한다.
  - 프로젝트에 적어 둔 준비 명령은 worktree를 새로 만들 때마다 리드보다 먼저 돈다(`bridge/entities/lead/setup.ts`). 저장소에 적힌 명령은 읽지 않는다: 받아 온 저장소가 사용자 몰래 명령을 돌리지 못하게, 사용자가 앱에 직접 적은 것만 돌린다. 준비 명령을 돌리고 리드를 띄우는 프로그램(`launch.ts`)이 앱과 따로 돌아, 앱을 닫아도 이어진다. 어디까지 했는지는 `lead.jsonl`에 남기고, 끝났다는 줄이 없으면 다음에 리드를 띄울 때 처음부터 다시 돌린다. 끝나면 그때의 내용을 `synced`로 삼아(`settleTrees`), 명령이 바꾼 것을 작업이 바꾼 것과 섞지 않는다.
  - `refs/mshr/works/<id>/{base,synced}`가 두 내용을 붙잡아 `git gc`가 치우지 않는다. worktree를 치울 때 함께 지운다.

### 계획 교체와 워커 실행

- CLI는 입력을 해석하고 결과를 표시한다. Core의 `lifecycle.ts`는 같은 그래프 잠금 안에서 기존 계획과 워커를 확인하고 새 계획을 기록한다. 워커도 이 잠금 안에서 소유권을 얻고 반납한다. 명령 실행 중에는 잠금을 놓는다.
- 계획을 등록할 때마다 UUID를 발급한다. `plan.ts`의 `currentPlan`은 ID와 기록 위치를 함께 반환한다. 위치는 현재 계획의 기록을 조회할 때만 쓴다. UUID가 없는 이전 로그는 계획 내용과 기록 시각으로 식별한다. 늦게 시작한 워커는 계획이 교체됐으면 실행하지 않는다. 그래프 버전은 계획을 교체해도 계속 증가한다. 지도는 전체 기록으로 버전을 계산하고 현재 계획의 상태 변화만 표시한다.
- 리드는 검토한 `msh task <node>`의 ID를 `--takeover --plan <id>`로 전달한다. 같은 노드 ID로 재계획했더라도 옛 ID는 거절한다. 동일 계획 내 재배정까지 구분해야 하는 작업은 `--claim`으로 완료한다.
- `worker-owner.ts`는 호스트·PID·OS 시작 시각으로 살아 있는 워커를 확인한다. 소유권을 얻을 때마다 별도 UUID를 발급하고, 같은 잠금 안에서 죽은 워커의 실행을 다시 대기열에 넣는다. Linux는 부팅 ID와 프로세스 시작 틱, macOS는 `ps`의 초 단위 시작 시각, Windows는 PowerShell에서 조회한 UTC 시작 틱을 쓴다. macOS sandbox(Codex, Antigravity) 안에서는 `ps`를 띄울 수 없어 `started` 대신 기록한 시각 `at`을 적는다. `ps`를 쓸 수 있는 쪽은 `at` 뒤에 시작한 프로세스를 재사용된 PID로 보고, 쓸 수 없는 쪽은 살아 있는 PID를 보호한다. 구버전은 `started`가 없는 기록을 손상으로 보고 워커를 새로 띄우지 않는다. 숫자만 남긴 구버전 파일은 살아 있는 PID를 보호한다. 구버전은 새 소유권 JSON을 읽지 못한다. 같은 그래프의 워커를 모두 종료한 뒤 CLI와 플러그인을 함께 갱신한다.
- `worker-file.ts`는 소유권 파일과 OS 조회를 연결한다. 시작 시각은 잠금 밖에서 조회하고 잠금 안에서 파일의 소유자가 그대로인지 확인한다. 호스트 이름이 다르면 조회와 대기는 계속하되 워커를 새로 띄우지 않는다. 다른 호스트의 실행이 끝났는지 확인한 뒤 `msh unlock`으로 기록을 회수한다. 같은 PID와 시작 시각의 로컬 프로세스가 살아 있거나, 살아 있는 PID의 시작 시각을 확인할 수 없으면 회수를 거절한다.
- 다른 호스트 또는 손상된 워커 기록을 만나면 `wait`와 후속 워커 시작 경로는 표준 오류에 복구 안내를 한 번 표시한다. 복구 명령에는 프로젝트 절대 경로와 그래프 이름을 명시한다. JSON에는 `workerWarnings`를 추가한다. 이미 기록한 완료·실패와 기존 대기 종료 사유는 유지한다.
- 실행을 멈추는 판단은 기록에서만 나온다. `stop` 이벤트는 돌던 노드를 대기로 돌리고 그래프를 멈춘다(`stopped`). 판이 오르므로 고르던 워커도 시작하지 못하고, 늦게 뜬 워커는 `acquireWorker`가 거절한다. 멈춘 뒤의 편집과 완료는 다음 `msh run`(reset)까지 워커를 돌리지 않는다. `stop { ids }`는 그 실행만 실패로 끝내고 재시도하거나 돌려보내지 않는다. 배정(claimed)은 msh가 띄운 프로세스가 아니므로 건드리지 않는다. 사용자가 앱에서 태스크 하나를 멈추면 `stop { ids, by: "user" }`를 남긴다. 이때는 서브에이전트의 배정도 끝내고, `msh wait`와 `msh status`가 리드에게 그 서브에이전트를 멈추고 다시 돌리지 말라고 알린다(`stoppedByUser`). 이렇게 멈춘 노드는 `msh run`이나 앞 노드의 수정으로는 다시 돌지 않는다: 리드는 이어 가려고 `msh run`을 자주 부르기 때문이다. 멤버가 쥔 노드는 멈추지 않는다. CLI에는 `by`를 남기는 길을 두지 않는다. 에이전트가 사용자인 척할 수 있어서다.
- 프로세스를 끝내는 규칙은 하나다: 기록된 상태가 그 실행을 더는 가리키지 않으면(`isCurrentRun`이 거짓) 끝낸다. `msh stop`, 돌던 노드의 삭제, 죽은 워커의 뒷정리가 모두 이 규칙을 쓴다. 살아 있는 워커가 자기 자식을 끝내고, 워커가 없거나 5초 안에 응답하지 않으면 `msh stop`이 직접 끝낸다. 새 워커는 노드를 시작하기 전에 남은 프로세스를 끝낸다. `startProcess`가 띄운 셸은 워커가 프로세스를 기록하고 알릴 때까지 명령을 시작하지 않고, 그 전에 워커가 죽으면 그대로 끝난다. 그래서 기록 없이 도는 명령이 남아 같은 명령이 두 번 도는 일이 없다. PID가 재사용됐을 수 있으므로 시작 시각이 기록과 맞을 때만 신호를 보낸다. 대표 프로세스가 끝나고 자식만 남은 그룹은 마지막 부팅 이후의 기록일 때만 끝낸다. 둘 다 조회할 수 없는 macOS sandbox 안에서는 신호를 보내지 않고, `msh stop`이 끝내지 못한 프로세스로 알린다.
- 워커가 SIGINT, SIGTERM, SIGHUP을 받으면 `stop`을 기록하고 자식을 끝낸 뒤 128+신호 번호로 끝난다. 두 번째 신호는 바로 끝낸다.
- 보장하지 않는 것: 스스로 새 세션을 만들어 그룹을 벗어난 자식, 정상으로 끝난 명령이 일부러 남긴 백그라운드 프로세스. Windows에서는 프로세스를 기록하지 않아 살아 있는 워커의 직접 자식만 끝낸다. macOS sandbox 안의 새 워커는 죽은 워커가 남긴 명령을 확인할 수 없어 끝내지 못하고 노드를 다시 시작한다.
- 손상된 `worker.pid`는 자동 회수하지 않는다. 워커가 모두 멈췄는지 확인한 뒤 `msh unlock --corrupt-worker`를 실행한다. 이 옵션은 잠금 안에서 기록이 그대로인지 확인하고 손상된 파일만 지운다. 정상 기록이나 살아 있는 PID가 확인된 기록은 지우지 않는다.
- 질문 번호는 재사용할 수 있다. 질문을 추가하거나 교체할 때는 새 `questionId`를 발급한다. 대기하던 쪽은 계획 ID와 질문 ID가 모두 일치할 때만 답을 받는다.
- 워커가 할 일은 `reshape.ts`가 판단한다. `hasPendingReshape`는 끝난 계획 노드의 수정안이나 펼칠 목록이 남았는지 보고, `hasPendingWork`는 여기에 워커가 실제로 평가할 노드를 더한다 (펼치기를 기다리는 템플릿, 목록을 다시 내는 동안 묶인 노드, budget에 멈춘 헤드리스 노드는 빼되, `when`·전체 `skipped` 건너뛰기와 유효한 캐시 적중처럼 비용 없이 끝나는 평가 및 budget 미기록 상태의 첫 확인은 할 일로 본다). 워커(`worker.ts`)는 잠금을 놓은 뒤 이번 실행 동안 기록이 늘었고 할 일이 남았을 때만 다시 잡는다. 그래서 잠금을 놓기 직전의 `msh done`을 놓치지 않고, 기록 없이 남는 일 때문에 끝없이 돌지 않는다. `wait`는 적용할 모양 변경이나 미해결 실패가 남으면 `done`으로 끝내지 않고 할 일이 남으면 `idle`로 깨우지 않는다. 지도는 적용할 모양 변경이 남으면 빠르게 갱신한다(`fast`).
- 워커가 적용하지 못한 모양 변경(펼치기 충돌, 재펼치기 목록 오류, 완료 뒤 무효화된 계획 노드 수정안)은 `reshape-failed { key, reason, rev }`로 남긴다. `deriveState`는 같은 판의 실패(`key → reason`)만 `failedReshapes`에 모으고, `plan`·`reset`·`patch`에서 지운다(`requeue`에서는 유지한다). 새 워커도 같은 실패를 다시 시도하지 않으며, 첫 `wait`는 `failed`로 알리고(`agent`가 먼저 반환돼도 읽지 않은 실패 위치는 건너뛰지 않는다) 이후 해결될 때까지 `done` 대신 `idle`로 두며 `msh status`에 사유를 표시한다. 사용자가 충돌을 치우면(`msh rm`, `msh run`) 다시 시도한다. 처음 펼치기가 실패하면 예전처럼 템플릿 노드를 실패로 기록한다.
- 예산은 잠금 안에서 최신 값과 요청 필드를 합친다. `wait`는 현재 계획의 실패와 파일 변경만 알린다. `wait.cursor`는 Core가 원자적으로 교체한다.
- 그래프 변경이 확정되는 시점은 `events.jsonl`에 이벤트를 기록했을 때다. `graph.json`은 조회용 사본이다. 사본 갱신 실패는 경고로 알리고 다음 계획 등록이나 편집 때 다시 만든다. 계획 등록은 대기 커서를 쓰지 않는다. 대기할 때 최신 계획의 시작 위치를 적용한다.
- `Store`는 그래프별 파일 경로를 관리한다. 잠금 획득과 회수는 `dir-lock.ts`, 이벤트 읽기와 추가는 `journal.ts`에 둔다. `Store`마다 `EventReader`가 개행까지 확정된 이벤트와 바이트 위치를 보관해 추가분만 파싱한다. 반환하는 이벤트 객체는 캐시와 공유되므로 호출부가 읽기 전용으로 다룬다. 개행 없는 마지막 줄은 조회 때마다 다시 읽고, 파일(`dev`·`ino`·`birthtimeMs`) 교체, 크기 축소, 같은 크기 재작성, 또는 이어 읽을 위치 앞뒤 경계가 달라진 재작성 시 처음부터 다시 읽는다. 마지막 줄의 쓰기가 끊기면 다음 이벤트를 새 줄에 쓴다. 불완전한 이벤트 자체는 복구할 수 없다.
- MCP의 `mshr_map`과 `mshr_map_data`는 서버 안에서 프로젝트 루트와 그래프 이름별로 최대 64개의 `Store`를 재사용한다. 조회 대상은 CLI의 `-C` 규칙을 따르고, 최근 프로젝트를 갱신하는 명령은 Core의 `replaceFile`로 완성된 JSON을 교체한다.
- 입력 파일과 실행 로그의 SHA-256은 64 KiB씩 읽어 계산한다. 로그 요약도 같은 크기로 읽으며 오류·보고 줄과 마지막 유효 줄만 보관한다. 개행 없는 긴 줄은 마지막 1 Mi 문자 단위(UTF-16 코드 단위), 헤드리스 러너 결과 해석은 로그의 마지막 4 MiB까지 읽는다.

이벤트는 늘 그래프 잠금 안에서 기록한다. 잠금은 한 호스트 안의 msh 프로세스끼리를 위한 것이다: 살아 있는 소유자의 잠금은 오래 쥐고 있어도 빼앗지 않고, 같은 호스트에서 소유자 프로세스가 죽었을 때만 회수한다. 다른 호스트가 쥔 잠금은 살았는지 알 수 없어 회수하지 않으며, `.mshr/`를 공유 파일 시스템에 두고 여러 호스트가 함께 쓰는 것은 지원하지 않는다. 소유자가 사라진 것을 사람이 확인했으면 `msh unlock`으로 지운다. 잠금은 소유자를 먼저 적은 임시 디렉터리를 제자리로 rename해 잡으므로 소유자 없는 잠금이 생기지 않고, 지울 때도 다른 이름으로 rename한 뒤 지워 빈 디렉터리가 남지 않는다. 죽은 소유자의 잠금 X는 `X.reclaim-<id>` 잠금을 잡은 쪽만 지운다 (`msh unlock`도 같다). 그 회수자가 죽으면 같은 방식으로 한 단계 아래에서 치운다. 본 트리에 쓰는 일은 저장소에 하나인 `.mshr/tree.lock` 안에서 한다 (그래프 잠금 → 본 트리 잠금 순서).

## 7. 언어와 패키지 구성

**TypeScript + Node 24 이상.** npm 스코프 `@mshr`와 맞고, `npx @mshr/cli`로 어느 에이전트 환경에서든 바로 쓸 수 있다. 기여 진입장벽도 낮다. Rust/Go 단일 바이너리는 시작 속도와 배포 편의가 장점이지만 v0에는 이득보다 비용이 크다.

pnpm 모노레포:

| 패키지 | 역할 |
|---|---|
| `@mshr/core` | 그래프 모델, 검증, 수정 연산, 스케줄러, 캐시, 상태 저장 |
| `@mshr/project` | 여러 일에 걸쳐 남는 것: 프로젝트와 등록한 폴더, 맡긴 작업과 worktree, 스킬의 자리와 모으기, 상태 폴더 |
| `@mshr/cli` | `msh` 명령, MCP 서버 |
| `@mshr/ui` | 실행 지도 화면 (`msh map` HTML `renderMapHtml`, MCP Apps 화면 `mapViewHtml`, 주소 `MAP_VIEW_URI`·`isMapViewUri`), 화면과 MCP 서버의 약속(`MAP_DATA_TOOL`, `MAP_IMAGE_TOOL`, `MapContent`, `MapResult`) |
| `@mshr/desktop` | 데스크톱 앱 (시험판, npm에 올리지 않음). 창은 Rust와 gpui로 그리고, 보일 내용은 Node 프로그램이 `@mshr/ui`의 함수로 정한다. 구조는 `packages/desktop/README.md` |
| `@mshr/term-*` | 터미널별 멤버 세션 연결 |
| `@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code` | 클라이언트 커넥터: 리드 몫 agent 노드를 그 클라이언트의 서브에이전트(T3 Code는 위임 스레드)로 넘기는 모양(`dispatch`)과 서브에이전트 정의 파일. `@mshr/t3code`는 T3 프로바이더 표도 갖는다 |

`skills/run-task-graph/SKILL.md`는 에이전트에게 언제 그래프를 쓰는지, 위 루프, 실패 시 patch 하는 법을 가르친다.

## 범위

처음(v0) 범위: 그래프 파일 검증, 수정 연산, run 노드 병렬 실행, wait/next/done 루프, 캐시, 이벤트 로그 기반 재개, 스킬.

그 뒤 구현됨: 헤드리스 러너, 조직(팀·역할·멤버)과 터미널 어댑터, worktree 격리, 이름 있는 그래프, `fixes`·`retries`, `each`/`vars`, 실행 중 펼치기(`each.from`)·`when`·`planner`, 산출물 선언(`outputs`)과 `msh why`, 비용 상한(`budget`), 실행 지도(`msh map`·`@mshr/ui`), `model`·`title`, 클라이언트 커넥터(`@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code`, `msh next --all`, `msh connect`), 작업자와 리드, 작업자끼리의 소통(`msh ask`·`tell`·`answer`·`inbox`·`hand-back`), 서브에이전트가 남은 작업을 이어서 하기(`--more`, `done --next`), MCP 서버(`msh mcp`), Claude·Codex·Antigravity 데스크톱 앱의 플러그인(`plugin/`, `plugin-antigravity/`), mshr 데스크톱 앱(시험판, `packages/desktop`).

나중: 실패할 때만 부르는 수리 노드(보류), 산출물을 저장하고 되살리는 캐시, 원격 실행.
