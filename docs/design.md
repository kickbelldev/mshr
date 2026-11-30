# mshr 설계 (v0)

작성: 2026-11-26 · 상태: v0 MVP 구현됨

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

노드 id는 `[a-z0-9][a-z0-9-_]*`. 그래프는 사이클이 없어야 한다.

v0에는 **조건 분기가 없다**. 노드가 실패하면 하위 노드는 막힌 상태로 남고, `msh wait`가 에이전트를 깨운다. 에이전트는 수정 연산으로 그래프를 고친다(예: 수정 노드를 추가하고 재실행).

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
3. agent 노드가 준비되면 `msh next`로 받아서 직접 하거나 서브에이전트에 맡긴다. 그 사이에도 다른 run 노드는 계속 돈다.
4. `msh done`으로 결과 요약을 남긴다. 하위 노드가 이어서 실행된다.
5. 실패로 깨어나면 `msh show`로 원인을 보고 `msh patch`로 그래프를 고친다.

### 헤드리스 러너 (구현됨)

agent 노드에 `runner`(또는 그래프 기본 `runner`)를 지정하면 msh가 헤드리스 에이전트 CLI를 띄워 병렬로 실행한다. 프리셋은 `claude`(`claude -p --permission-mode acceptEdits`), `codex`(`codex exec --full-auto`)이고, 그래프의 `runners`에서 명령을 덮어쓰거나 새로 정의한다. 프롬프트(지시문, 상위 요약, 재시도 피드백)는 stdin과 `MSHR_PROMPT_FILE`로 전달한다. 출력 마지막 줄들이 요약이 되고, `FAILED:` 줄이나 0이 아닌 종료 코드는 실패다. 러너별 동시 실행 상한(`max`, 기본 3). `msh rerun <id> --note "..."`는 다음 시도의 프롬프트에 피드백을 붙인다.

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
- run 노드의 출력 해시는 종료 코드 + stdout/stderr 기준(`fingerprint: exit`면 종료 코드만). 선언한 출력 파일은 v1에서.
- run 노드는 `inputs`를 선언했을 때만 캐시한다. `rerun`은 그 노드의 캐시를 무시한다.
- agent 노드는 `msh done`에 넘긴 요약/출력이 출력 해시가 된다.

## 6. 상태 저장

프로젝트 루트의 `.mshr/` 아래에 둔다 (기본적으로 gitignore 권장).

```
.mshr/
  graph.json        현재 그래프 스냅샷
  events.jsonl      모든 상태 변화의 추가 전용 로그 (재개와 디버깅의 근거)
  runs/<node>/      노드별 stdout, stderr, 요약
  cache/<hash>      콘텐츠 주소 캐시
  worker.pid        백그라운드 워커
  lock              동시 수정 방지 파일 잠금
```

DB 없이 파일만 쓴다. 워커가 죽어도 `events.jsonl`로 상태를 복원하고 `msh run`으로 이어 간다.

## 7. 언어와 패키지 구성

**TypeScript + Node 20 이상.** npm 스코프 `@mshr`와 맞고, `npx @mshr/cli`로 어느 에이전트 환경에서든 바로 쓸 수 있다. 기여 진입장벽도 낮다. Rust/Go 단일 바이너리는 시작 속도와 배포 편의가 장점이지만 v0에는 이득보다 비용이 크다.

pnpm 모노레포:

| 패키지 | 역할 |
|---|---|
| `@mshr/core` | 그래프 모델, 검증, 수정 연산, 스케줄러, 캐시, 상태 저장 |
| `@mshr/cli` | `msh` 명령. core의 얇은 래퍼 |
| `@mshr/mcp` (나중) | 같은 엔진을 MCP 도구로 노출 |

`skills/mshr/SKILL.md`는 에이전트에게 언제 그래프를 쓰는지, 위 루프, 실패 시 patch 하는 법을 가르친다.

## v0 범위

포함: 그래프 파일 검증, 수정 연산, run 노드 병렬 실행, wait/next/done 루프, 캐시, 이벤트 로그 기반 재개, 스킬.

제외(나중): 헤드리스 에이전트 어댑터, MCP 래퍼, 조건 분기, 출력 파일 선언, 웹 대시보드, 원격 실행.
