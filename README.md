<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg">
    <img src="assets/brand/logo-light.svg" alt="mshr" height="64">
  </picture>
</p>

<p align="center"><b>The agent drives. The graph pulls.</b><br>에이전트는 판단하고, 작업은 그래프가 끈다.</p>

AI 에이전트(Claude Code, Codex, Antigravity, T3 Code, Cursor 등)가 쓰는 작업 그래프 런타임. 명령어는 `msh`.

썰매꾼(musher)이 개 팀을 몰듯, 에이전트는 계획과 판단만 하고 실제 작업은 그래프를 따라 병렬로 달린다.

- 준비된 노드는 단계 대기 없이 바로 병렬 실행
- 셸, 테스트, 빌드 같은 결정적 작업은 런타임이 직접 실행하고, 판단이 필요한 노드만 에이전트에게 넘김
- 결과가 같으면 하위 노드 재실행 생략 (콘텐츠 해시 캐시)
- 재계획은 그래프 전체가 아니라 수정 연산(추가, 삭제, 연결 변경)으로
- 실행 중에 그래프가 스스로 펼쳐짐 (조사 노드의 결과로 항목마다 노드 만들기, 조건, 계획 노드)
- 에이전트에게는 결과 요약만 반환

> 상태: 0.x. 그래프 파일 형식과 명령은 1.0 전까지 바뀔 수 있다. 설계는 [docs/design.md](docs/design.md).

## 설치

Node.js 24 이상이 필요하다.

```sh
npm install -g @mshr/cli     # 또는 pnpm add -g @mshr/cli
msh --version
```

설치 없이 한 번만 써 볼 때는 `npx @mshr/cli --help`.

### 에이전트에게 사용법 알려주기

새 그래프를 계획하고 작업을 위임할 때는 `msh skill`로 실행 지침을 읽는다. 기존 그래프를 인계받거나 실패 원인과 재실행 범위를 확인할 때는 `msh skill inspect`로 점검 지침을 읽는다.

- **Claude Code, Claude 데스크톱**: 플러그인으로 설치한다. 플러그인에 msh가 들어 있어서 npm 설치가 따로 필요 없고(Node.js 24+만), 대화 옆에 그래프 상태 패널이 뜬다.
  ```
  /plugin marketplace add kickbelldev/mshr
  /plugin install mshr@mshr
  ```
  또는 프로젝트에 직접 넣는다: `mkdir -p .claude/skills && cp -R "$(dirname "$(msh skill --path)")" "$(dirname "$(msh skill inspect --path)")" .claude/skills/`
- **Codex, ChatGPT 데스크톱**: `codex plugin marketplace add kickbelldev/mshr` 후 `codex plugin add mshr@mshr`. 실행 지도는 MCP 앱 화면(`msh mcp`)으로 뜬다. 자세한 내용은 [docs/plugins.md](docs/plugins.md).
- **Antigravity**: 저장소를 받은 뒤 `agy plugin install <저장소>/plugin-antigravity` (앱은 Customizations > Marketplace에서 로컬 폴더 추가). 서브에이전트 정의 3개와 스킬이 들어 있고, 실행 지도는 대화 옆 패널(aux_pane)로 뜬다. 자세한 내용은 [docs/plugins.md](docs/plugins.md).
- **T3 Code**: `msh connect t3code`로 위임 스레드(`delegate_task`) 사용법을 본다. T3 스레드 안에서 `msh next --all --client t3code [--provider <id>]`를 실행하면 리드가 `delegate_task`에 넘길 위임 인자를 돌려주며(`--provider`와 `MSHR_T3_PROVIDER`를 모두 생략하면 리드와 같은 프로바이더를 쓴다), 실험 기능인 `msh connect t3code --workflow`로 리드 없이 그래프를 돌리는 T3 워크플로를 설치할 수 있다. 자세한 내용은 [skills/run-task-graph/references/clients.md](skills/run-task-graph/references/clients.md).
- **Codex, Cursor 등**: `msh skill >> AGENTS.md` 처럼 규칙 파일에 넣거나, `msh skill --path`가 알려 주는 파일을 참조하게 한다.

그다음 에이전트에게 "빌드와 테스트를 mshr로 돌려 줘"처럼 말하면 에이전트가 그래프를 쓰고 실행한다.

## 1분 안에 캐시와 실패 복구 확인하기

Node.js와 `msh`가 있으면 빈 임시 폴더에서 바로 실행할 수 있다. 아래 명령은 macOS와 Linux용이다.

```sh
cd "$(mktemp -d)"
printf 'ok' > input.txt
cat > mshr.yaml <<'YAML'
version: 1
nodes:
  read:
    run: cat input.txt
    inputs: [input.txt]
  check:
    run: grep -q ok input.txt
    needs: [read]
    inputs: [input.txt]
  independent:
    run: echo independent
    inputs: []
YAML
msh plan --strict
msh run --foreground                 # 세 노드 모두 실행
msh run --foreground                 # 세 노드 모두 캐시 적중
printf 'bad' > input.txt
msh run --foreground                 # read와 check만 다시 실행하고 check 실패
msh why check
printf 'ok again' > input.txt
msh run --foreground --strict        # check 복구, independent는 계속 캐시 적중
```

`plan --strict`는 알 수 없는 노드 필드를 오류로 처리한다. 기본 모드에서는 경고만 표시한다. CI에서 `run --foreground --strict --json`을 쓰면 `outcome`에 따라 완료는 0, 필수 작업 또는 그래프 확장 실패는 1, 배정 대기 등 미완료는 3으로 종료한다. 기존 명령의 기본 종료 코드는 유지된다.

## 써 보기

```sh
cd your-project
msh plan mshr.yaml   # 그래프 검증하고 불러오기 (예: examples/basic.yaml)
msh run              # 백그라운드에서 시작, 바로 돌아온다
msh wait             # agent 노드 준비, 실패, 완료 때 돌아온다
msh next             # agent 노드 받기
msh done review --claim <token> --summary "..."   # msh next가 출력한 명령
msh run && msh wait  # 코드 수정 후 다시: 바뀐 노드만 실행
msh answer m1 "..."   # 일하는 에이전트가 물은 것에 답하기 (msh wait가 질문과 명령을 보여 준다)
msh tell all "..."    # 일하는 에이전트들에게 알리기
msh stop             # 돌고 있는 것을 모두 멈춘다. msh run으로 이어 간다 (노드 하나만: msh stop test)
msh status           # 노드마다 한 줄
msh resume           # 현재 그래프의 인계 정보와 다음 행동
msh doctor           # 변경 파일 중 inputs에서 빠진 파일과 산출물 변동 확인
msh impact --rerun test       # 강제 실행할 노드와 다시 평가할 범위
msh patch ops.json --dry-run  # 편집으로 풀릴 배정과 영향 범위
msh why test         # 왜 다시 돌았는지(또는 캐시를 썼는지), 다음에 다시 돌지
msh map --open       # 실행 지도: 그래프, 시도별 시간 막대, 요약과 비용을 HTML 한 장으로
msh map --serve --open  # 계속 갱신되는 지도. 에이전트의 질문과 승인 요청에 화면에서 바로 답한다
```

새 세션에서는 `msh -C <프로젝트> -g <그래프> resume`으로 담당자, 실패 원인 노드, 예산과 다음 명령을 확인한다. 이때 작업을 맡거나 대기 알림을 소비하지 않는다. `doctor`는 현재 그래프 전체의 입력 범위를 검사한다. 특정 검사가 파일 변경을 감지하는지는 `msh why <id>`로 확인한다. 미리보기의 재평가 대상은 캐시를 쓸 수도 있다. 위 조회 명령은 모두 `--json`을 받는다.

실행 지도는 좁은 창에서 [실패·진행·차단 작업 목록](docs/images/run-map-overview.png)을 먼저 보여 준다. 넓은 창에서는 [그래프와 작업 상세](docs/images/run-map-graph.png)를 나란히 볼 수 있다. `each`로 펼친 작업처럼 같은 모양으로 반복되는 갈래는 그래프에서 표 하나로 묶인다. 작업 상세의 **Rerun impact**를 열면 재평가할 후속 작업으로 이동할 수 있다.

상태는 프로젝트의 `.mshr/`에 저장된다. msh가 그 안에 `.gitignore`를 만들어 git에서 자동으로 뺀다. 명령 전체는 `msh --help`, 명령 하나는 `msh <명령> --help`.

오래된 캐시 항목, 지운 노드의 실행 파일, 주인 없는 Git ref(`refs/mshr/clean/*`, `refs/mshr/plans/*`)는 `msh gc`로 정리한다. `msh gc --dry-run`으로 지울 목록을 먼저 볼 수 있고, 참조 없는 캐시는 `--days`(기본 7일)보다 오래된 것만 지운다. worktree에서 반영되지 못하고 남은 작업(`refs/mshr/kept/*`)은 개수만 알려 주고, `msh gc --kept`를 줄 때만 지운다.

## 그래프 파일

기본 파일은 프로젝트 루트의 `mshr.yaml`이다 (JSON도 된다).

```yaml
version: 1
nodes:
  install:
    run: pnpm install --frozen-lockfile  # 설치 폴더가 지워져도 복원하도록 매번 확인
  build:
    run: pnpm build
    needs: [install]
    inputs: ["src/**", tsconfig.json, package.json, pnpm-lock.yaml]
    outputs: ["dist/**"]     # test가 dist/를 읽으므로, 빌드 결과가 바뀌면 test가 다시 돈다
  test:
    run: pnpm test
    needs: [build]
    inputs: ["src/**", "test/**", package.json, pnpm-lock.yaml]
    optional: true           # 실패해도 review가 원인을 정리할 수 있게 막지 않는다
  review:
    agent: 테스트 결과를 보고 실패 원인을 정리해라.
    needs: [test]
```

### 노드 필드

노드는 `run`(런타임이 셸로 실행), `agent`(에이전트에게 넘김), `approve`(사용자의 승인을 기다림) 세 종류다. 셋 중 하나만 쓴다.

**기본**

| 필드 | 값 | 설명 |
|---|---|---|
| `run` | 문자열 | 셸 명령. msh가 직접 실행한다. |
| `agent` | 문자열 | 에이전트에게 줄 지시문. |
| `approve` | 문자열 | 사용자에게 물을 말. `msh approve`나 `msh reject`로 답을 기록할 때까지 아래 노드가 기다린다. 위쪽 노드가 다시 실행되면 새로 묻는다. |
| `title` | 문자열 | 지도·패널에 id 대신 크게 보이는 짧은 이름. 터미널(`msh status`, `msh resume`)과 서브에이전트 이름에는 id와 함께 나온다. 바꿔도 캐시를 무효화하지 않는다. |
| `needs` | id 목록 | 먼저 끝나야 하는 노드. 진짜 의존만 적는다 (불필요한 연결은 병렬성을 줄인다). |
| `inputs` | glob 목록 | 결과에 영향을 주는 파일. 캐시 키에 들어간다. **run 노드는 `inputs`가 있어야 캐시된다.** `needs`에만 의존하면 `inputs: []`. 테스트나 검사 노드는 읽는 소스와 테스트 파일을 적는다. agent 노드는 `inputs` 없이도 캐시되므로, 지시문이 근거로 삼는 파일(명세 등)을 적어야 그 파일을 고쳤을 때 다시 돈다. |
| `cwd` | 경로 | 실행 폴더 (프로젝트 루트 기준). |
| `env` | 맵 | 추가 환경 변수. 일반 `run`은 부모의 `MSHR_GRAPH`와 `MSHR_ROOT`를 물려받지 않는다. 같은 그래프를 열려면 명령에 `-C`와 `-g`를 주거나 이 두 변수를 명시한다. |
| `envInputs` | 이름 목록 | 결과에 영향을 주는 바깥 환경 변수 (예: `[NODE_ENV, API_URL]`). 값이 바뀌면 다시 실행한다. 적지 않은 변수의 변화는 캐시가 알지 못한다. 캐시하는 명령에 `$이름`으로 쓴 변수가 빠져 있으면 `msh plan`이 경고한다. 기록에는 값 대신 해시만 남는다. |
| `timeout` | 초 | run 노드 제한 시간. 서버, watch 모드, 네트워크처럼 멈출 수 있는 명령에 건다. |
| `fingerprint` | `log`(기본) \| `exit` | 하위 노드 캐시에 쓸 출력 해시. `exit`는 종료 코드만 본다. 실행 시간이 찍히는 테스트처럼 출력이 매번 바뀌는 명령에 쓴다. 출력을 읽는 하위 agent 노드 앞에서는 쓰지 않는다(`msh plan`이 경고한다). |
| `outputs` | glob 목록 | 이 노드가 만드는 파일 (예: `["dist/**"]`). 하나도 안 생기면 실패, 내용이 바뀌면 로그가 같아도 아래 노드가 다시 돌고, 캐시가 있어도 파일이 지워지거나 바뀌었으면 다시 실행한다. agent 노드에도 쓸 수 있다. |
| `report` | 정규식 | 요약에 넣을 줄을 고른다 (예: `"PASS\|FAIL"`). 없으면 마지막 몇 줄. |

**실패와 재시도**

| 필드 | 값 | 설명 |
|---|---|---|
| `retries` | 숫자 | 실패하면 자동으로 다시 실행할 횟수 (기본 0, `fixes`가 있으면 2). agent 노드는 실패 요약을 피드백으로 받는다. |
| `fixes` | id 또는 id 목록 | 이 노드(보통 검사)가 실패하면 적은 위쪽 노드를 검사 출력을 노트로 붙여 다시 돌린다. 같은 출력으로 두 번 실패하면 일찍 멈춘다. |
| `optional` | `true` | 실패해도 아래 노드를 막지 않는다 (참고용 린트, 실패가 예상되는 테스트). |

**노드 여러 개를 한 번에**

| 필드 | 값 | 설명 |
|---|---|---|
| `each` | 맵 목록 | 항목마다 노드를 하나씩 만든다. 노드 id에 `{이름}`이 있어야 한다 (예: `research-{tool}`). 다른 노드의 `needs`에 `research-{tool}`을 쓰면 만들어진 노드 전부를 기다린다. |
| `each` | `{ from: <id>, path: <위치> }` | 실행 중에 펼친다. `from` 노드의 결과(JSON) 목록에서 항목마다 노드를 만든다. 목록이 바뀌면 다시 펼치고, 그대로인 항목은 캐시를 유지한다. 객체 항목은 `{필드}`, 모든 항목은 `{item}`, `{index}`를 준다. |
| `vars` | 맵 | 지시문, 명령, `inputs`, `needs`, `fixes` 안의 `{이름}`을 바꾼다. `{id}`는 노드 id. |

`[ ]`나 `{ }` 안에서 `{이름}`이 든 값은 따옴표로 감싼다 (YAML이 맵으로 읽는다). `run` 안의 값은 셸 단어 하나로 인용되어 들어간다.

**결과와 분기**

| 필드 | 값 | 설명 |
|---|---|---|
| `result` | 문자열 | 이 노드가 남길 구조화된 결과(JSON)의 모양 설명. run 노드는 `$MSHR_RESULT` 파일에 JSON을 쓰고, 헤드리스 에이전트는 그렇게 하라는 안내를 받고, 대화형 에이전트는 `msh done <id> --result '<json>'`. 아래 노드는 프롬프트에서, run 노드는 `$MSHR_UPSTREAM` JSON 파일에서 본다. |
| `when` | 조건 | 거짓이면 노드는 `skipped`. 예: `{ from: judge, path: verdict, equals: needs-work }`. 비교는 `equals`, `notEquals`, `in: [...]`, 또는 생략(값이 참인지). `from`은 `needs`에 있어야 한다. 기다리던 노드가 모두 skipped면 이 노드도 skipped. |
| `planner` | `true` | 결과가 그래프 수정안 `{ "ops": [...] }`이다 (`msh patch`와 같은 연산). 끝나면 엔진이 적용한다. 자기와 자기 위쪽 노드는 못 바꾼다. |

**에이전트 노드 실행**

| 필드 | 값 | 설명 |
|---|---|---|
| `runner` | 러너 이름 \| `host` | agent 노드를 누가 처리할지. `claude`, `codex` 또는 그래프의 `runners`에 정의한 이름이면 msh가 헤드리스 에이전트를 띄워 병렬로 돌린다. `host`면 호스트 에이전트가 `msh next`로 받는다. 생략하면 팀의 `runner`(팀이 있을 때) 또는 그래프의 `runner`(팀이 없을 때), 없으면 `host`. |
| `model` | `fast` \| `default` \| `deep` \| 모델 이름 | agent 노드의 모델. 내장 러너는 `claude`면 fast→haiku, deep→opus, `codex`면 추론 강도 low/high로 바꾸고, 직접 정의한 러너는 `$MSHR_MODEL_TIER`·`$MSHR_MODEL`로 받는다. 리드 클라이언트의 서브에이전트(`msh next --all`)도 같은 등급을 쓴다. 바꾸면 노드를 다시 돌린다. |
| `team` | 팀 이름 | 이 노드를 맡는 팀 (기능 단위). 그 팀 멤버가 처리한다. |
| `role` | 역할 이름 | 필요한 역할 (frontend, backend 같은 직무). 팀이 없으면 이 역할을 가진 어느 팀 멤버든 맡는다. |
| `review` | 역할 이름 | 끝나면 이 역할의 다른 팀 멤버가 리뷰하는 `<id>-review` 노드를 붙인다. 자동 리뷰는 Git 검토 범위가 일치할 때만 캐시를 재사용한다. 격리된 검토나 대상을 확인할 수 없는 경우 다시 검토한다. |

동적 목록에는 영문 소문자와 숫자 위주의 고유 키를 권장한다. 예를 들어 `src/a.ts`와 `src-a.ts`는 같은 ID로 바뀐다. 충돌하면 두 항목의 순번과 ID를 표시하고 확장을 멈춘다. 순서가 고정된 목록은 `{index}`를 써도 된다.

### 그래프 필드

| 필드 | 설명 |
|---|---|
| `version` | 항상 `1`. |
| `nodes` | 노드 id → 노드 정의. |
| `runner` | agent 노드의 기본 러너. |
| `budget` | 헤드리스 agent 실행 상한: `{ usd, agentRuns }` (마지막 plan 이후 합계, 재시도 포함). 닿으면 새 agent 실행을 멈추고 `msh wait`가 알린다. `msh budget --usd 10`으로 올린다. 사람 없이 돌릴 때 걸어 두자. |
| `runners` | 러너 정의. 이름 → 명령 문자열 또는 `{ command, max }`(동시 실행 상한, 기본 3). 프롬프트는 stdin과 `$MSHR_PROMPT_FILE`로 전달된다. 내장 `claude`, `codex`를 덮어쓸 수 있다. |
| `teams` | 팀 이름 → `{ owns: [glob], runner, isolation, description }`. `owns`는 팀끼리 겹칠 수 없다. |
| `org` | 조직 안전장치: `maxMembers`(기본 8), `maxPerTeam`(기본 4), `isolation`(`shared` 기본 \| `worktree`), `share`(worktree에 링크할 경로, 기본 `node_modules`). |

예시는 [examples/basic.yaml](examples/basic.yaml)과 [graphs/](graphs/), 인계·진단과 `msh impact --rerun <id>`·`msh patch ops.json --dry-run` 사용법은 [점검 스킬](skills/inspect-task-graph/SKILL.md), 에이전트가 그래프를 쪼개는 지침은 [skills/run-task-graph/SKILL.md](skills/run-task-graph/SKILL.md), 클라이언트 서브에이전트 연동은 [skills/run-task-graph/references/clients.md](skills/run-task-graph/references/clients.md) (`msh skill clients`), 여러 대화형 세션을 팀으로 돌리는 지침은 [skills/run-task-graph/references/teams.md](skills/run-task-graph/references/teams.md) (`msh skill teams`).

## 패키지

| 패키지 | 설명 |
|---|---|
| [`@mshr/cli`](packages/cli) | `msh` 명령. 설치할 것은 이것 하나다. |
| [`@mshr/core`](packages/core) | 그래프 모델, 검증, 스케줄러, 캐시 |
| [`@mshr/ui`](packages/ui) | 실행 지도 화면: `msh map`의 HTML과 MCP Apps 화면(Claude 사이드 패널, ChatGPT·Codex 사이드바) (cli에 포함) |
| [`@mshr/term-cmux`](packages/term-cmux), [`@mshr/term-herdr`](packages/term-herdr), [`@mshr/term-orca`](packages/term-orca), [`@mshr/term-t3code`](packages/term-t3code) | 대화형 멤버용 터미널 어댑터 (cli에 포함). tmux는 core에 내장. |
| [`@mshr/claude-code`](packages/claude-code), [`@mshr/codex`](packages/codex), [`@mshr/antigravity`](packages/antigravity), [`@mshr/t3code`](packages/t3code) | 클라이언트 커넥터: 리드 몫 agent 노드를 Claude Code·Codex·Antigravity 서브에이전트, T3 Code 위임 스레드로 넘긴다 (`msh next --all`, `msh connect`; cli에 포함). |

## 개발

```sh
git clone https://github.com/kickbelldev/mshr && cd mshr
pnpm install --frozen-lockfile
pnpm verify       # 빌드 → 플러그인 번들 갱신 → 테스트
pnpm typecheck
export PATH="$PWD/bin:$PATH"   # 저장소의 msh를 바로 쓰기
```

저장소 작업 규칙은 [AGENTS.md](AGENTS.md), 배포 방법은 [docs/releasing.md](docs/releasing.md). 그 밖의 문서는 [docs/README.md](docs/README.md)([설계](docs/design.md), [플러그인](docs/plugins.md), [브랜드](docs/brand.md))에 있다.

## 라이선스

MIT
