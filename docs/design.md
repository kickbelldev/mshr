# mshr 설계

작성: 2026-11-26 · 갱신: 2026-11-30 · 상태: 0.x (아래 "범위"에 구현된 것과 나중 것을 정리)

mshr는 기존 AI 에이전트(Claude Code, Codex, Cursor, Gemini CLI 등)가 가져다 쓰는 **작업 그래프 런타임**이다. 에이전트 자체가 아니라, 에이전트가 셸에서 부르는 CLI(`msh`)와 그 사용법을 알려주는 스킬로 제공한다. MCP 서버는 나중에 같은 엔진 위의 얇은 래퍼로 추가한다.

## 왜 만드나

에이전트용 작업 그래프 도구는 이미 여럿 있지만 대부분 할 일 목록(트래커)이다. 에이전트가 작업을 하나씩 꺼내 직접 실행하고 상태만 기록한다. mshr는 그래프를 **직접 실행**하는 쪽을 맡는다.

| 원칙 | 의미 |
|---|---|
| 노드 단위 즉시 실행 | 준비된 노드는 레이어(단계) 대기 없이 바로 병렬 실행한다. |
| 결정적 작업은 런타임이 | 셸, 테스트, 빌드처럼 판단이 필요 없는 작업은 런타임이 실행하고, 판단이 필요한 노드만 에이전트에게 넘긴다. |
| 결과 기반 캐시 | 상위 노드 출력이 같으면 하위 노드 재실행을 생략한다 (early cutoff). |
| 수정 연산으로 재계획 | 그래프 전체를 다시 쓰지 않고 노드 추가, 삭제, 연결 변경 연산만 적용한다. |
| 요약만 반환 | 에이전트에게는 짧은 요약만 돌려주고, 원문 로그는 필요할 때만 조회한다. |
| 에이전트 비종속 | 특정 에이전트나 모델 API에 묶이지 않는다. v0의 런타임은 LLM을 직접 부르지 않는다. |

## 1. 그래프 파일

기본 파일은 `mshr.yaml`. 같은 구조의 JSON도 받는다(에이전트가 생성하기 쉬움).

```yaml
version: 1
nodes:
  install:
    run: pnpm install
    inputs: [package.json, pnpm-lock.yaml]
  test:
    run: pnpm test
    needs: [install]
    inputs: ["src/**", "test/**"]
  lint:
    run: pnpm lint
    needs: [install]
  review:
    agent: 테스트와 린트 결과를 보고 실패 원인을 정리해라
    needs: [test, lint]
```

### 노드 필드

| 필드 | 설명 |
|---|---|
| `run` | 셸 명령. 있으면 run 노드. 런타임이 실행한다. |
| `agent` | 에이전트에게 줄 지시문. 있으면 agent 노드. `run`과 동시에 쓸 수 없다. |
| `needs` | 의존 노드 id 목록. 모두 성공해야 준비 상태가 된다. |
| `inputs` | 캐시 키에 들어갈 파일 glob 목록. run 노드는 이것을 선언해야(빈 목록 포함) 캐시된다. 선언이 없으면 무엇이 바뀌었는지 알 수 없으므로 항상 실행한다. |
| `cwd`, `env` | run 노드의 작업 디렉터리와 환경 변수. |
| `timeout` | run 노드 제한 시간(초). |
| `fingerprint` | 출력 해시 방식. `log`(기본): 종료 코드 + 전체 출력. `exit`: 종료 코드만. 실행 시간이 찍히는 테스트처럼 출력이 매번 달라지는 명령용. |
| `outputs` | 노드가 만드는 파일 glob. 아래 5절 캐시 참고. |

그 밖의 필드(`retries`, `fixes`, `optional`, `each`, `vars`, `result`, `when`, `planner`, `runner`, `model`, `team`, `role`, `review`, `report`)는 README의 노드 필드 표에 있다.

노드 id는 `[a-z0-9][a-z0-9-_]*`. 그래프는 사이클이 없어야 한다.

노드가 실패하면 하위 노드는 막힌 상태로 남고(`optional` 노드는 막지 않는다), `msh wait`가 에이전트를 깨운다. 에이전트는 수정 연산으로 그래프를 고친다(예: 수정 노드를 추가하고 재실행). 검사 노드의 `fixes`는 실패를 위쪽 노드로 자동으로 돌려보낸다.

분기는 처음(v0)에는 없었고 지금은 데이터로 한다: 노드가 구조화된 결과(`result`)를 남기면, 아래 노드는 `when`으로 그 값에 따라 돌거나 건너뛰고(`skipped`), `each: { from }`은 결과 목록의 항목마다 노드를 펼치며, `planner` 노드는 결과로 그래프 수정안을 낸다. 자유로운 if/else 문법은 두지 않는다.

## 2. 노드 상태

```
pending → ready → running → succeeded
                          ↘ failed
       (agent 노드) ready → claimed → succeeded / failed
상위가 실패하면: blocked
캐시 적중: cached (succeeded와 같이 취급)
```

## 3. CLI (`msh`)

| 명령 | 하는 일 |
|---|---|
| `msh init` | `.mshr/` 상태 디렉터리 생성 |
| `msh plan <file>` | 그래프 파일 검증 후 현재 그래프로 적재 |
| `msh add <id> --run "..." / --agent "..." [--needs a,b]` | 노드 추가 |
| `msh rm <id>` | 노드 삭제 |
| `msh dep <id> --needs a,b` | 의존 관계 변경 |
| `msh rerun <id>` | 캐시를 무시하고 다시 실행 |
| `msh patch <ops.json>` | 여러 수정 연산을 검사 후 원자적으로 적용 (`-`는 stdin) |
| `msh run` | 백그라운드 워커를 띄워 준비된 노드를 즉시 병렬 실행 |
| `msh wait [--timeout 60]` | 에이전트가 나설 일이 생길 때만 반환 (agent 노드 준비, 지난 wait 이후 새 실패, 전체 완료, 더 진행할 수 없음, 타임아웃) |
| `msh next` | 준비된 agent 노드 하나를 claim하고 지시문과 상위 결과 요약을 출력 |
| `msh done <id> [--summary "..."] [--output file]` | agent 노드 완료 |
| `msh fail <id> [--reason "..."]` | agent 노드 실패 |
| `msh status` | 그래프 전체 한 화면 요약 |
| `msh show <id> [--log]` | 노드 상세, `--log`는 원문 출력 |
| `msh graph [--format mermaid]` | 그래프 출력 |
| `msh why <id>` | 노드가 지난번에 왜 돌았는지(또는 캐시를 썼는지), 다음 실행에 다시 돌지 |
| `msh map [--out f] [--open]` | 실행 지도: 그래프, 시도별 시간 막대, 요약·비용을 HTML 한 장으로 |
| `msh budget [--usd n] [--runs n]` | 헤드리스 agent 실행 상한 보기·바꾸기 |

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

연산 목록 전체를 적용한 결과가 유효할 때만(id 충돌 없음, 사이클 없음, 실행 중 노드 삭제 없음) 한 번에 반영한다. 삭제·변경된 노드의 하위만 무효화된다.

## 4. 에이전트 노드 처리

v0에서 런타임은 LLM을 부르지 않는다. API 키가 필요 없고 어떤 에이전트에도 붙는다.

기본 루프:

1. 에이전트가 그래프를 만들고 `msh plan` → `msh run`.
2. `msh wait`로 대기. 그동안 run 노드는 런타임이 병렬로 돌린다.
3. agent 노드가 준비되면 `msh next`로 받아서 직접 하거나, `msh next --all`로 전부 받아 클라이언트 서브에이전트에 맡긴다(아래 클라이언트 커넥터). 그 사이에도 다른 run 노드는 계속 돈다.
4. `msh done`으로 결과 요약을 남긴다. 하위 노드가 이어서 실행된다.
5. 실패로 깨어나면 `msh show`로 원인을 보고 `msh patch`로 그래프를 고친다.

### 헤드리스 러너 (구현됨)

agent 노드에 `runner`(또는 그래프 기본 `runner`)를 지정하면 msh가 헤드리스 에이전트 CLI를 띄워 병렬로 실행한다. 프리셋은 `claude`(`claude -p --permission-mode acceptEdits`), `codex`(`codex exec --full-auto`)이고, 그래프의 `runners`에서 명령을 덮어쓰거나 새로 정의한다. 프롬프트(지시문, 상위 요약, 재시도 피드백)는 stdin과 `MSHR_PROMPT_FILE`로 전달한다. 출력 마지막 줄들이 요약이 되고, `FAILED:` 줄이나 0이 아닌 종료 코드는 실패다. 러너별 동시 실행 상한(`max`, 기본 3). `msh rerun <id> --note "..."`는 다음 시도의 프롬프트에 피드백을 붙인다.

### 클라이언트 커넥터 (구현됨)

헤드리스 러너는 백그라운드 프로세스라 사람이 클라이언트에서 볼 수 없다. 리드가 서브에이전트를 가진 클라이언트(Claude Code, Codex) 안에서 돌면, 리드 몫 agent 노드를 그 클라이언트의 서브에이전트로 넘긴다.

- `msh next --all [--client <name>] [--lease <분>]`: 리드 몫으로 준비된 agent 노드를 모두 claim하고 노드마다 서브에이전트용 프롬프트를 만든다. 프롬프트 끝에는 정확한 `msh done` / `msh fail` 호출이 들어 있어, 서브에이전트가 직접 결과를 남긴다. 리드는 `msh wait`로 돌아간다.
- **배정(assignment)**: claim 순간 한 번 확정되는 기록이다. 노드 id, 그 노드가 ready가 된 회차(`epoch`, 이벤트 번호), claim 토큰, 캐시 키, 그리고 같은 상태에서 읽은 지시문·cwd·model. 서브에이전트 프롬프트는 이 기록으로만 만든다(claim 뒤에 노드가 교체돼도 그 배정의 값). 결과 파일은 배정마다(`result-<토큰>.json`), 로그는 호출마다(`log-<uuid>`) 따로 쓴다.
- **판정 규칙은 하나**(`observeAssignment` / `stillAssigned`): 호출한 쪽이 처음 본 배정의 상태·회차·토큰·키·시도 수가 잠금 안에서도 그대로일 때만 완료·실패를 기록한다. CLI는 `--file`, `--result-file`을 읽거나 worktree를 반영하기 전에 배정을 관찰해 core까지 넘긴다.
- **완료 순서**(모두 한 잠금 안): 배정 대조 → 쥔 쪽 대조와 작업 공간 반영(실패하면 그 이유로 실패 기록) → 산출물 해시 → 로그 공개 → 캐시 → finish → 쥔 쪽 해제. 파일 작업이 finish보다 먼저라 중간에 실패해도 노드는 성공이 아니고 다시 done할 수 있다.
- **쥔 쪽(Holder)**: 배정을 쥐고 일한 쪽(팀 멤버)의 작업 공간 반영과 해제는 `Holder`(`holds` / `apply` / `release`) 한 경로로만 한다. core가 완료·실패 잠금 안에서 `holds()`로 쥔 쪽의 기록도 바로 그 배정(같은 노드, 같은 claim 토큰)을 가리키는지 다시 대조하고, 그럴 때만 `apply`와 `release`를 부른다. 그래서 실패한 노드를 다시 done 할 때 그 노드를 예전에 맡았던 멤버가 지금 하는 다른 작업의 worktree가 반영되거나 멤버가 풀리지 않는다. 멤버 구현은 `memberHolder`(core/holder.ts) 하나다.
- **배정 상태를 바꾸는 모든 기록은 그래프 잠금 안에서 한다**: claim(노드 고르기·기록·지시문 확정을 같은 상태로), 완료·실패, 해제(만료·멤버 종료는 관찰한 토큰을 담고, msh release, 그래프 수정의 재배정, 배치 배정 실패 시 되돌리기), 재평가(reset, requeue, rerun, plan, patch). 잠금 밖의 기록은 워커의 ready/start/cached/skipped와 자기가 실행한 노드의 finish뿐이고, 이들은 pending이나 running 노드에만 적용돼 claim·ready 상태의 agent 노드를 바꾸지 않는다.
- **잠금 자체**(`graph.lock/`): mkdir로 잡고 안에 소유자 기록(`owner.json`: pid, 호스트, 이번 잠금의 id)을 쓴다. 살아 있는 소유자의 잠금은 오래 쥐고 있어도 빼앗지 않는다(잠금 안에서 worktree를 반영하므로 시간으로 판정하지 않는다). 회수는 같은 호스트의 소유자 프로세스가 죽었을 때, 소유자 기록 없이 10초가 지났을 때(mkdir 직후 죽음), 다른 호스트 것이 10분 지났을 때만 하고, 짧은 회수 잠금(`graph.lock.reclaim`) 안에서 버려졌다고 본 그 소유자 id가 그대로일 때만 지운다(두 대기자가 차례로 지우다 새 소유자의 잠금을 지우지 않게). 해제는 소유자 id가 자기 것일 때만 한다. 같은 프로세스 안의 중첩 잠금은 기다리지 않고 그대로 실행한다. 끝내 못 잡으면 소유자 pid를 알려 준다.
- 기본 그래프도 서브에이전트 명령에 `-g main`으로 적는다. `--lease`는 분 단위 숫자만 받는다(0은 기한 없음).
- claim에는 기한이 있다(기본 60분). 서브에이전트가 `msh done` 없이 사라지면 `msh wait`(와 다음 `next --all`)가 기한이 지난 claim을 풀어 다시 ready로 돌린다. 해제 이벤트에도 토큰을 담아, 두 프로세스가 같은 만료를 봐도 그 사이 다시 넘어간 claim은 풀지 않는다.
- 코어는 클라이언트를 모른다. `ClientConnector`(dispatch, setupFiles, guide)를 커넥터 패키지가 구현한다. `dispatch`는 그 클라이언트에서 서브에이전트를 띄우는 인자 모양을 돌려준다. `msh connect <name>`은 서브에이전트 정의 파일을 프로젝트에 쓴다.
  - `@mshr/claude-code`: Agent 도구 호출(subagent_type, model, description, run_in_background, prompt). 정의 파일 `.claude/agents/mshr-step.md`가 없으면 general-purpose.
  - `@mshr/codex`: 사용자 정의 에이전트 `.codex/agents/mshr_step{,_fast,_deep}.toml`. 서브에이전트를 띄울 때 모델 지정이 버전에 따라 막혀 있어, 모델 등급마다 정의 파일을 따로 둔다. 없으면 내장 worker.
- 모델 등급: agent 노드의 `model`(fast, default, deep 또는 모델 이름). 커넥터와 내장 러너가 실제 모델로 바꾼다(Claude: haiku/기본/opus, Codex: 추론 강도 low/기본/high). 모델은 캐시 키에 들어간다(지정이 없으면 예전 키와 같다).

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

쏠림 신호는 옮겨 와서 그 노드를 실제로 맡을 수 있는(역할이 맞는) 멤버만 놀고 있는 멤버로 꼽는다. 경계 신호는 같은 폴더에서 일할 때 claim 시점에 이미 바뀌어 있던 파일을 적어 두고(`claim-files.json`) 그 뒤 바뀐 파일만 노드의 변경으로 센다. 같은 시간에 일하던 팀의 자기 영역 변경과는 구별할 수 없어 그런 경우는 알리지 않는다(놓칠 수는 있어도 엉뚱한 노드를 짚지는 않는다). 정확히 잡으려면 `isolation: worktree`.

안전장치: 살아 있는 멤버가 있는 팀은 `msh team rm`이 거부한다. `msh team merge a --into b`는 a의 `owns`를 b에 더하고 a의 노드와 멤버를 b로 옮긴 뒤 a를 지운다. 진행 중인 claim은 풀지 않는다(멤버와 노드가 같이 옮겨 가므로). 합친 팀의 멤버 수가 `maxPerTeam`을 넘으면 거부한다.

신호 전 구간 시험: `node scripts/signals-e2e.mjs [--worktree]`는 tmux에 각본 멤버(`scripts/fake-member.mjs`, LLM 없음)를 띄우고 스크립트가 리드를 맡아, `msh wait`가 멤버 없음, 질문 교착, 쏠림, (worktree면) 경계 신호로 깨어나고 리드의 대응으로 그래프가 끝나는지 확인한다.

역할을 넘는 일: `role`만 있고 `team`이 없는 노드는 그 역할을 가진 아무 팀 멤버가 맡는다. `review: <role>`은 다른 팀의 그 역할 멤버가 하는 `<id>-review` 노드를 붙인다. `msh note --role r`은 역할 노트(작업 지시에 붙음), `msh ask --role r --wait`는 다른 팀 같은 역할에게 묻는 질문 노드다. 긴 글은 `--file`로 넘긴다(셸 인자에 `>`나 따옴표가 들어가면 멤버 에이전트가 권한 확인에서 멈춘다).

팀에 남은 일이 없는 멤버는 `msh org`에만 보이고 리드를 깨우지 않는다 (기다리는 멤버는 비용이 거의 없고, 옮겨서 도움이 되는 경우는 위 불균형 신호가 알린다).

멤버 관리: 터미널 어댑터로 띄운 멤버는 주기적으로 살아 있는지 확인해 죽으면 노드를 풀고, 일이 있는데 놀고 있으면 한 줄 안내를 입력해 깨운다.

### 작업 공간 분리

`org.isolation: worktree`(팀별로 `isolation`도 가능)면 멤버와 헤드리스 agent 노드가 각자 git worktree(프로젝트 밖 캐시 폴더)에서 일한다. 작업을 받을 때 본 트리 작업 디렉터리의 지금 내용(커밋 안 된 것 포함, 임시 인덱스로 스냅숏)으로 맞추고, 끝나면 그 기준 이후 변경만 본 트리에 `git apply`로 한 번에 반영한다. 충돌하면 아무것도 적용하지 않고 노드를 실패로 두며, 변경은 커밋으로 남겨 둔다. 사용자의 HEAD, 인덱스, 브랜치는 건드리지 않는다. 바뀐 파일을 정확히 알기 때문에 경계 신호도 추정 없이 낸다. `org.share`(기본 `node_modules`)는 worktree에 링크한다.

### 여러 그래프

`msh plan <file> -g <name>`으로 이름 있는 그래프를 나란히 둔다. 상태는 `.mshr/graphs/<name>/`에 따로 있고, 명령은 `msh -g <name> ...` 또는 `MSHR_GRAPH`로 고른다. 다른 파일에서 온 그래프를 덮어쓰는 plan은 `--replace` 없이는 거부한다.

### 터미널 어댑터

`TerminalAdapter`(spawn, send, read, alive, close, 선택적으로 status). tmux 내장. cmux(macOS, 실험적), herdr(macOS·Linux), orca(데스크톱), T3 Code(스레드)는 `@mshr/term-<name>` 패키지로 CLI와 함께 배포된다. 그 밖의 터미널은 같은 이름 규칙의 패키지나 `--term ./adapter.mjs`(기본 내보내기) 모듈로 붙인다.

`status()`는 터미널이나 앱이 세션 상태를 직접 알려 줄 때만 구현한다: working(턴 진행 중, 깨우지 않음), idle, waiting(사람의 답을 기다림, `msh org`에 보임), exited(죽은 멤버로 처리). herdr는 프로그램이 보고한 상태, T3 Code는 스레드 상태를 쓴다. 없거나 undefined면 msh는 alive()와 화면 끝의 프롬프트로 짐작한다.

## 5. 캐시

```
cache_key = hash(노드 정의, inputs 파일 내용 해시, 상위 노드 출력 해시)
```

- 키가 같은 성공 결과가 있으면 실행하지 않고 `cached`로 표시한다.
- 상위 노드를 다시 돌렸는데 출력 해시가 같으면 하위 노드의 키도 같으므로 자연히 건너뛴다.
- run 노드의 출력 해시는 종료 코드 + stdout/stderr 기준(`fingerprint: exit`면 종료 코드만). 결과(`result`)가 있으면 그것도 넣는다.
- run 노드는 `inputs`를 선언했을 때만 캐시한다. `rerun`은 그 노드의 캐시를 무시한다.
- agent 노드는 `msh done`에 넘긴 요약/출력이 출력 해시가 된다. agent 노드는 `inputs` 없이도 캐시되므로, 지시문이 근거로 삼는 파일(명세, 브리프)은 `inputs`에 적어야 그 파일이 바뀔 때 다시 돈다. `msh plan`이 "per SPEC.md"처럼 읽으라는 파일이 `inputs`에 없으면 알려 준다.
- `outputs`(산출물 파일 glob)를 선언하면: 성공했는데 걸리는 파일이 없으면 실패로 보고, 파일 내용 해시를 출력 해시에 넣어 로그가 같아도 산출물이 바뀌면 아래 노드가 다시 돌고, 캐시 적중이어도 지금 파일이 그때와 다르거나 지워졌으면 다시 실행한다. 캐시는 산출물 자체를 저장하거나 되살리지 않는다(빌드 시스템의 원격 캐시와 다른 점).
- 캐시를 쓸지 정할 때 그 이유(첫 실행, 바뀐 입력 파일, 바뀐 상위 출력, rerun, inputs 없음, 산출물 바뀜)를 `runs/<node>/key.json`에 적어 두고 `msh why`가 보여 준다.

## 5b. 비용 상한

그래프의 `budget: { usd, agentRuns }`는 msh가 띄우는 헤드리스 agent 실행의 합계 상한이다(마지막 plan 이후, 재시도와 자동 돌려보내기 포함, 캐시는 세지 않음). 닿으면 돌고 있는 실행은 끝까지 가고 새 agent 실행만 멈춘다. `budget` 이벤트가 남고 `msh wait`가 `budget` 이유로 리드를 깨운다. 리드는 `msh budget --usd n`으로 올리거나 멈춘다. run 노드와 호스트·대화형 멤버의 노드는 막지 않는다(비용을 msh가 알 수 없다). `usd`는 비용을 알려 주는 러너(`claude -p`의 JSON 출력)에서만 센다.

## 6. 상태 저장

프로젝트 루트의 `.mshr/` 아래에 둔다 (기본적으로 gitignore 권장).

```
.mshr/
  graph.json        현재 그래프 스냅샷
  events.jsonl      모든 상태 변화의 추가 전용 로그 (재개와 디버깅의 근거)
  runs/<node>/      노드별 출력(log), 프롬프트, 결과, 캐시 판단 이유(key.json)
  cache/<hash>      콘텐츠 주소 캐시
  worker.pid        백그라운드 워커
  graph.lock/       그래프 수정 잠금 (msh 프로세스끼리)
  map.html          msh map이 쓰는 실행 지도
```

DB 없이 파일만 쓴다. 워커가 죽어도 `events.jsonl`로 상태를 복원하고 `msh run`으로 이어 간다.

## 7. 언어와 패키지 구성

**TypeScript + Node 20 이상.** npm 스코프 `@mshr`와 맞고, `npx @mshr/cli`로 어느 에이전트 환경에서든 바로 쓸 수 있다. 기여 진입장벽도 낮다. Rust/Go 단일 바이너리는 시작 속도와 배포 편의가 장점이지만 v0에는 이득보다 비용이 크다.

pnpm 모노레포:

| 패키지 | 역할 |
|---|---|
| `@mshr/core` | 그래프 모델, 검증, 수정 연산, 스케줄러, 캐시, 상태 저장 |
| `@mshr/cli` | `msh` 명령. core의 얇은 래퍼 |
| `@mshr/claude-code`, `@mshr/codex` | 클라이언트 커넥터: agent 노드를 그 클라이언트의 서브에이전트로 (4절) |
| `@mshr/term-<name>` | 터미널 어댑터 (cmux, herdr, orca, t3code) |
| `@mshr/ui` (예정) | 실행 지도와 사이드 패널 화면 |
| `@mshr/mcp` (나중) | 같은 엔진을 MCP 도구로 노출 |

`skills/mshr/SKILL.md`는 에이전트에게 언제 그래프를 쓰는지, 위 루프, 실패 시 patch 하는 법을 가르친다.

## 범위

처음(v0) 범위: 그래프 파일 검증, 수정 연산, run 노드 병렬 실행, wait/next/done 루프, 캐시, 이벤트 로그 기반 재개, 스킬.

그 뒤 구현됨: 헤드리스 러너, 조직(팀·역할·멤버)과 터미널 어댑터, worktree 격리, 이름 있는 그래프, `fixes`·`retries`, `each`/`vars`, 실행 중 펼치기(`each.from`)·`when`·`planner`, 산출물 선언(`outputs`)과 `msh why`, 비용 상한(`budget`), 실행 지도(`msh map`).

나중: MCP 래퍼, 실패할 때만 부르는 수리 노드(보류), 산출물을 저장하고 되살리는 캐시, 원격 실행.
