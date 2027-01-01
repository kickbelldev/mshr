# 그래프 파일

[English](graph-file.md) · 한국어

바로 돌려 볼 수 있는 예시는 [examples/](../examples/README.ko.md)에 있다.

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

## 편집기에서 자동완성

파일 맨 위에 이 줄을 넣으면 쓰는 동안 필드 이름과 설명이 뜨고, 잘못 쓴 곳이 표시됩니다.

```yaml
# yaml-language-server: $schema=https://raw.githubusercontent.com/kickbelldev/mshr/main/docs/graph.schema.json
```

- **VS Code:** Red Hat의 [YAML 확장](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml)을 설치합니다.
- **Zed:** 따로 설치할 것이 없습니다.
- **JetBrains IDE:** 대신 `# $schema: <같은 주소>`라고 씁니다.
- **JSON으로 쓴 그래프:** 맨 위 단계에 `"$schema"` 필드로 같은 주소를 넣습니다. msh는 이 필드를 무시합니다.

편집기는 `msh plan --strict`처럼 파일의 모양을 보고 모르는 필드를 표시합니다. 적은 노드, 팀, 러너가 정말 있는지, 순환이 있는지는 `msh plan`만 알 수 있습니다. 이 주소는 mshr의 최신 버전을 따라가므로, 예전 `msh`는 편집기가 권하는 필드를 모를 수 있습니다.

## 노드 필드

노드는 `run`(런타임이 셸로 실행), `agent`(에이전트에게 넘김), `approve`(사용자의 승인을 기다림) 세 종류다. 셋 중 하나만 쓴다.

**기본**

| 필드 | 값 | 설명 |
|---|---|---|
| `run` | 문자열 | 셸 명령. msh가 직접 실행한다. |
| `agent` | 문자열 | 에이전트에게 줄 지시문. |
| `approve` | 문자열 | 사용자에게 물을 말. `msh approve`나 `msh reject`로 답을 기록할 때까지 아래 노드가 기다린다. 묻기 전에, 통과한 뒤 파일이 바뀐 검사와 `review:` 리뷰를 다시 한다. 승인은 이 노드와 위쪽 노드가 `inputs`나 `outputs`에 적은 파일과, 아래 `run` 노드의 `inputs`까지 미친다. 그 파일이 바뀌거나 위쪽 노드가 다시 실행되면 더 나아가지 않고 새로 묻는다. 승인받은 작업이 스스로 바꾼 파일은 세지 않으므로, `run` 노드가 바꾸는 파일은 `outputs`에 적는다. 도는 동안 적지 않은 파일이 바뀌면 다음 명령 전에 다시 묻는다. 승인 한 번으로 아래 `run` 노드는 한 번만 성공한다. `inputs`가 없어도 `msh run`을 다시 부를 때 또 실행하지 않는다. 다른 `run` 노드를 거쳐 이어진 `run` 노드도 같고, `agent` 노드 뒤의 `run` 노드는 해당하지 않는다. |
| `options` | 목록 \| 맵 | `approve` 노드에서 사용자가 고를 안, 2~6개. 승인하려면 하나를 골라야 하고, 고른 것이 이 노드의 결과가 된다. [여러 안 중 고르게 하기](#여러-안-중-고르게-하기) 참고. |
| `recommend` | `options` 중 하나 | 추천하는 안. 표시만 하고 미리 골라 두지는 않는다. |
| `title` | 문자열 | 지도에 id 대신 크게 보이는 짧은 이름. 터미널(`msh status`, `msh resume`)과 서브에이전트 이름에는 id와 함께 나온다. 바꿔도 캐시를 무효화하지 않는다. |
| `needs` | id 목록 | 먼저 끝나야 하는 노드. 진짜 의존만 적는다 (불필요한 연결은 병렬성을 줄인다). |
| `inputs` | glob 목록 | 결과에 영향을 주는 파일. 캐시 키에 들어간다. **run 노드는 `inputs`가 있어야 캐시된다**(승인 뒤의 명령은 `approve` 참고). `needs`에만 의존하면 `inputs: []`. 테스트나 검사 노드는 읽는 소스와 테스트 파일을 적는다. agent 노드는 `inputs` 없이도 캐시되므로, 지시문이 근거로 삼는 파일(명세 등)을 적어야 그 파일을 고쳤을 때 다시 돈다. |
| `cwd` | 경로 | 실행 폴더 (프로젝트 루트 기준). |
| `env` | 맵 | 추가 환경 변수. 일반 `run`은 부모의 `MSHR_GRAPH`와 `MSHR_ROOT`를 물려받지 않는다. 같은 그래프를 열려면 명령에 `-C`와 `-g`를 주거나 이 두 변수를 명시한다. |
| `envInputs` | 이름 목록 | 결과에 영향을 주는 바깥 환경 변수 (예: `[NODE_ENV, API_URL]`). 값이 바뀌면 다시 실행한다. 적지 않은 변수의 변화는 캐시가 알지 못한다. 캐시하는 명령에 `$이름`으로 쓴 변수가 빠져 있으면 `msh plan`이 경고한다. 기록에는 값 대신 해시만 남는다. |
| `timeout` | 초 | run 노드 제한 시간. 서버, watch 모드, 네트워크처럼 멈출 수 있는 명령에 건다. |
| `fingerprint` | `log`(기본) \| `exit` | 하위 노드 캐시에 쓸 출력 해시. `exit`는 종료 코드만 본다. 실행 시간이 찍히는 테스트처럼 출력이 매번 바뀌는 명령에 쓴다. 출력을 읽는 하위 agent 노드 앞에서는 쓰지 않는다(`msh plan`이 경고한다). |
| `outputs` | glob 목록 | 이 노드가 만드는 파일 (예: `["dist/**"]`). 하나도 안 생기면 실패, 내용이 바뀌면 로그가 같아도 아래 노드가 다시 돌고, 캐시가 있어도 파일이 지워지거나 바뀌었으면 `run` 노드는 다시 실행한다. agent 노드에도 쓸 수 있는데, 그 파일을 고치면 고친 내용을 그대로 둔다. 에이전트는 다시 돌지 않고 아래 노드가 고친 파일로 다시 돈다. 파일이 하나라도 지워졌으면 에이전트가 다시 돈다. 아래 노드가 이 파일을 고쳐도 된다(초안을 쓰고 다듬기). 그렇게 고친 것 때문에 위 노드나 고친 노드가 다시 돌지는 않고, 그 뒤에 직접 고친 내용은 위가 `run` 노드여도 지켜진다. 고치는 노드도 그 파일을 자기 `outputs`에 적으면 msh가 사람이 고친 것과 구분할 수 있다. |
| `report` | 정규식 | 요약에 넣을 줄을 고른다 (예: `"PASS\|FAIL"`). 없으면 마지막 몇 줄. |

**실패와 재시도**

| 필드 | 값 | 설명 |
|---|---|---|
| `retries` | 숫자 | 실패하면 자동으로 다시 실행할 횟수 (기본 0, `fixes`가 있으면 2). 헤드리스 에이전트의 `result`가 없거나 맞지 않으면 `fixes`가 있어도 기본으로 한 번 더 하게 한다. `fixes` 없이 `retries: 0`을 적으면 하지 않는다. agent 노드는 실패 요약을 피드백으로 받는다. |
| `fixes` | id 또는 id 목록 | 이 노드(보통 검사)가 실패하면 적은 위쪽 노드를 검사 출력을 노트로 붙여 다시 돌린다. 같은 출력으로 두 번 실패하면 일찍 멈춘다. |
| `optional` | `true` | 실패해도 아래 노드를 막지 않는다 (참고용 린트, 실패가 예상되는 테스트). |

**노드 여러 개를 한 번에**

| 필드 | 값 | 설명 |
|---|---|---|
| `each` | 맵 목록 | 항목마다 노드를 하나씩 만든다. 노드 id에 `{이름}`이 있어야 한다 (예: `research-{tool}`). 다른 노드의 `needs`에 `research-{tool}`을 쓰면 만들어진 노드 전부를 기다린다. |
| `each` | `{ from: <id>, path: <위치> }` | 실행 중에 펼친다. `from` 노드의 결과(JSON) 목록에서 항목마다 노드를 만든다. 목록이 바뀌면 다시 펼치고, 그대로인 항목은 캐시를 유지한다. 객체 항목은 `{필드}`, 모든 항목은 `{item}`, `{index}`를 준다. |
| `vars` | 맵 | 지시문, 명령, `options`, `inputs`, `needs`, `fixes` 안의 `{이름}`을 바꾼다. `{id}`는 노드 id. |

`[ ]`나 `{ }` 안에서 `{이름}`이 든 값은 따옴표로 감싼다 (YAML이 맵으로 읽는다). `run` 안의 값은 셸 단어 하나로 인용되어 들어간다.

**결과와 분기**

| 필드 | 값 | 설명 |
|---|---|---|
| `result` | JSON Schema 또는 문자열 | 이 노드가 남길 구조화된 결과(JSON). [JSON Schema](#결과-확인)로 적으면 노드가 끝날 때 결과가 맞는지 확인한다. 문자열은 설명일 뿐이고, 결과가 있는지만 확인한다. run 노드는 `$MSHR_RESULT` 파일에 JSON을 쓰고, 헤드리스 에이전트는 그렇게 하라는 안내를 받고, 대화형 에이전트는 `msh done <id> --result '<json>'`. 아래 노드는 프롬프트에서, run 노드는 `$MSHR_UPSTREAM` JSON 파일에서 본다. |
| `when` | 조건 | 거짓이면 노드는 `skipped`. 예: `{ from: judge, path: verdict, equals: needs-work }`. 비교는 `equals`, `notEquals`, `in: [...]`, 또는 생략(값이 참인지). `from`은 `needs`에 있어야 한다. 기다리던 노드가 모두 skipped면 이 노드도 skipped. |
| `planner` | `true` | 결과가 그래프 수정안 `{ "ops": [...] }`이다 (`msh patch`와 같은 연산). 끝나면 엔진이 적용한다. 자기와 자기 위쪽 노드는 못 바꾼다. |

**에이전트 노드 실행**

| 필드 | 값 | 설명 |
|---|---|---|
| `runner` | 러너 이름 \| `host` | agent 노드를 누가 처리할지. `claude`, `codex` 또는 그래프의 `runners`에 정의한 이름이면 msh가 헤드리스 에이전트를 띄워 병렬로 돌린다. `host`면 호스트 에이전트가 `msh next`로 받는다. 생략하면 팀의 `runner`(팀이 있을 때) 또는 그래프의 `runner`(팀이 없을 때), 없으면 `host`. |
| `model` | `fast` \| `default` \| `deep` \| 모델 이름 | agent 노드의 모델. 내장 러너는 `claude`면 fast→haiku, deep→opus, `codex`면 추론 강도 low/high로 바꾸고, 직접 정의한 러너는 `$MSHR_MODEL_TIER`·`$MSHR_MODEL`로 받는다. 리드 클라이언트의 서브에이전트(`msh next --all`)도 같은 등급을 쓴다. 바꾸면 노드를 다시 돌린다. |
| `web` | `true` \| `false` | msh가 띄우는 agent 노드가 웹에서 찾아보게 한다. 기본은 꺼져 있다. 켜면 내장 `claude` 러너는 `WebSearch`와 `WebFetch`를 허락하고, `codex`는 Codex에 해 둔 설정 대신 지금의 웹 페이지를 찾는다(`web_search=live`). 직접 정의한 러너는 `$MSHR_WEB`으로 받는다(`1` 또는 빈 값). `host`면 호스트 에이전트의 설정을 따른다. 데스크톱 앱에서 웹을 끄고 맡긴 작업은 `true`로 적어도 열리지 않는다. 바꾸면 노드를 다시 돌린다. |
| `maxAge` | `30m`, `12h`, `7d` | agent 노드의 결과를 다시 쓰는 기간. 없으면 지시문, `inputs`, 위쪽 결과가 그대로인 한 계속 다시 써서, 지난달에 한 웹 조사도 되풀이하지 않는다. 모든 노드가 끝난 뒤의 `msh run`이나 `msh plan`은 새 실행이고, 이때 기간을 넘긴 결과는 새로 찾는다. 도중에 멈췄거나 실패한 실행은 아무리 오래됐어도 이미 찾은 것으로 이어 간다. 끝난 그래프에 노드를 더하거나 다른 노드를 `msh rerun`할 때도 새로 찾지 않는다. 매일 돌린다면 `1d`보다 `12h`처럼 여유를 둔다. 이 값을 바꾼 것만으로는 노드를 다시 돌리지 않는다. |
| `skills` | 이름 목록 | 이 agent 노드에게 줄 스킬 (예: `[frontend-design, my-plugin:charts]`). `msh skills`에 나오는 이름으로 적는다. 작업의 프롬프트에 스킬마다 이름, 설명, 읽을 자리가 들어간다. 스킬의 내용이 바뀌면 노드를 다시 돌린다. |
| `team` | 팀 이름 | 이 노드를 맡는 팀 (기능 단위). 그 팀 멤버가 처리한다. |
| `role` | 역할 이름 | 필요한 역할 (frontend, backend 같은 직무). 팀이 없으면 이 역할을 가진 어느 팀 멤버든 맡는다. |
| `review` | 역할 이름 | 끝나면 이 역할의 다른 팀 멤버가 리뷰하는 `<id>-review` 노드를 붙인다. 자동 리뷰는 Git 검토 범위가 일치할 때만 캐시를 재사용한다. 격리된 검토나 대상을 확인할 수 없는 경우 다시 검토한다. |

동적 목록에는 영문 소문자와 숫자 위주의 고유 키를 권장한다. 예를 들어 `src/a.ts`와 `src-a.ts`는 같은 ID로 바뀐다. 충돌하면 두 항목의 순번과 ID를 표시하고 확장을 멈춘다. 순서가 고정된 목록은 `{index}`를 써도 된다.

### 결과 확인

아래 노드가 결과의 필드에 기대면 `result`를 [JSON Schema](https://json-schema.org/)(2020-12)로 적는다.

```yaml
research:
  agent: 우리와 경쟁하는 도구를 찾아라.
  result:
    type: object
    required: [tools]
    properties:
      tools:
        type: array
        items:
          type: object
          required: [name]
          properties:
            name: { type: string, description: npm 패키지 이름 }
            stars: { type: number }
compare-{name}:
  agent: "{name}을 우리 것과 비교해라."
  each: { from: research, path: tools }
```

- **필요한 필드는 `required`에 적는다.** JSON Schema에서는 여기 없는 필드가 빠져도 맞는 결과다. 필드만 있고 `required`가 없는 스키마는 `msh plan`이 경고한다.
- **`msh plan`이 읽는 쪽도 확인한다.** 스키마에 없는 필드를 읽는 `each`나 `when`, 늘 목록이라고 할 수 없는 것을 펼치는 `each`, 나올 수 없는 값과 비교하는 `when`은 거절한다.
- **맞지 않는 결과는 받지 않는다.** `msh done`은 무엇이 틀렸는지 알리고, 아무것도 기록하지 않고, 배정을 그대로 둔다. 에이전트는 JSON을 고쳐 다시 실행하면 된다. 헤드리스 에이전트는 같은 설명을 받아 한 번 더 시작한다. run 노드는 실패하고, 요약에 설명이 남는다.
- 모르는 키워드는 오류다. 잘못 쓴 이름이 조용히 무시되지 않게 하기 위해서다. `format`은 확인하지 않는다.

### 여러 안 중 고르게 하기

사용자가 여러 안 중 하나를 골라야 하면 `approve` 노드에 `options`를 적는다.

```yaml
layout:
  approve: 어떤 배치로 만들까요?
  needs: [draft-sidebar, draft-tabs]
  options:
    sidebar: 왼쪽 사이드바. 긴 메뉴를 넣기 좋다.
    tabs: 위쪽 탭. 작은 화면에 좋다.
  recommend: sidebar
build-sidebar:
  agent: 사이드바 배치로 만든다.
  needs: [layout]
  when: { from: layout, equals: sidebar }
build-tabs:
  agent: 탭 배치로 만든다.
  needs: [layout]
  when: { from: layout, equals: tabs }
```

- **결과는 왼쪽에 적은 이름**(여기서는 `sidebar`나 `tabs`)이고, 사용자에게는 오른쪽 글이 보인다. `options: [staging, production]`처럼 목록으로 적으면 글이 곧 결과다.
- **`when`으로 갈라진다.** `options`에 없는 값과 견주는 `when`은 `msh plan`이 거절한다. 무엇을 골랐는지만 알면 되는 노드는 `when`을 빼도 된다. 다른 결과처럼 고른 값과 사용자가 덧붙인 말을 받는다.
- **사용자는 실행 지도나 데스크톱 앱에서 고르거나 리드에게 말한다.** 리드는 `msh approve layout --ask <ask id> --option sidebar --answer "..."`로 기록한다. 고르지 않은 승인은 기록되지 않는다.
- **마음에 드는 안이 없으면 거절한다.** `options`가 없을 때와 똑같이 처리된다.

## 그래프 필드

| 필드 | 설명 |
|---|---|
| `version` | 항상 `1`. |
| `title` | 무엇을 요청했는지 한 줄로. 작업 목록과 지도에서 이 실행의 이름이 된다. 없으면 그래프 이름이나 프로젝트 폴더 이름을 보인다. |
| `nodes` | 노드 id → 노드 정의. |
| `runner` | agent 노드의 기본 러너. |
| `budget` | 헤드리스 agent 실행 상한: `{ usd, agentRuns }` (마지막 plan 이후 합계, 재시도 포함). 닿으면 새 agent 실행을 멈추고 `msh wait`가 알린다. `msh budget --usd 10`으로 올린다. 사람 없이 돌릴 때 걸어 두자. |
| `runners` | 러너 정의. 이름 → 명령 문자열 또는 `{ command, max }`(동시 실행 상한, 기본 3). 프롬프트는 stdin과 `$MSHR_PROMPT_FILE`로 전달된다. 내장 `claude`, `codex`를 덮어쓸 수 있다. |
| `teams` | 팀 이름 → `{ owns: [glob], runner, isolation, description }`. `owns`는 팀끼리 겹칠 수 없다. |
| `org` | 조직 안전장치: `maxMembers`(기본 8), `maxPerTeam`(기본 4), `isolation`(`shared` 기본 \| `worktree`), `share`(worktree에 링크할 경로, 기본 `node_modules`). |

## 엄격한 검사와 CI

`msh plan`은 모르는 필드가 있으면 경고한다. 노드뿐 아니라 그래프 맨 위, 팀, 러너, `budget`, `org`, `when`, `each`도 본다. `--strict`를 쓰면 오류로 처리한다. 맨 위에서 `x-`로 시작하는 필드는 알리지 않으므로 YAML 앵커에 쓸 값을 둘 수 있다. CI에서 `msh run --foreground --strict --json`을 쓰면 `outcome`에 따라 완료는 0, 필수 작업 또는 그래프 확장 실패는 1, 배정 대기 등 미완료는 3으로 종료한다. `--strict`가 없는 `run --foreground`는 노드가 실패해도 0으로 끝난다.
