<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg">
    <img src="assets/brand/logo-light.svg" alt="mshr" height="64">
  </picture>
</p>

<p align="center"><b>The agent drives. The graph pulls.</b><br>에이전트는 판단하고, 작업은 그래프가 끈다.</p>

Claude Code, Codex 같은 AI 에이전트에게 여러 단계짜리 일을 맡길 때 쓰는 작업 그래프 런타임이다. 에이전트가 할 일과 순서를 파일 하나에 적으면, 명령어 `msh`가 그 순서대로 나란히 돌리고 어디까지 왔는지 화면으로 보여 준다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/run-map-dark.png">
    <img src="docs/images/run-map-light.png" alt="실행 지도: 작업 그래프와, 사용자가 답할 질문과 승인 요청" width="920">
  </picture>
</p>

- **기다리지 않는다.** 앞 작업이 끝난 것부터 바로 나란히 돈다. 테스트와 빌드는 msh가 직접 실행하고, 판단이 필요한 작업만 에이전트에게 넘긴다.
- **같은 일을 두 번 하지 않는다.** 바뀐 파일과 관련된 작업만 다시 돌고, 나머지는 지난 결과를 쓴다.
- **실패하면 고칠 사람에게 돌아간다.** 테스트가 실패하면 그 출력을 붙여 코드를 고친 에이전트에게 다시 맡긴다.
- **물어보고 진행한다.** 에이전트의 질문과 승인 요청에 실행 지도에서 바로 답할 수 있다.
- **일하면서 계획을 바꾼다.** 조사 결과에 따라 작업을 늘리거나, 도는 중에 그래프를 고칠 수 있다.

혼자 금방 끝나는 일이나 명령 하나는 그냥 실행하는 편이 낫다. 단계가 서로 기대거나, 여러 에이전트가 나눠 하거나, 고치고 검사하기를 되풀이할 때 쓴다.

> 상태: 0.x. 그래프 파일 형식과 명령은 1.0 전까지 바뀔 수 있다.

## 설치

Node.js 24 이상이 필요하다 (`node --version`으로 확인). 쓰는 앱에 맞는 것 하나만 고르면 된다. 플러그인에는 msh와 사용법이 함께 들어 있다.

**Claude Code**: 대화창에 입력한다. 대화 옆에 그래프 상태 패널도 뜬다.

```
/plugin marketplace add kickbelldev/mshr
/plugin install mshr@mshr
```

**Codex, ChatGPT 데스크톱**: 터미널에서 실행한다.

```sh
codex plugin marketplace add kickbelldev/mshr
codex plugin add mshr@mshr
```

**Antigravity**: 저장소를 받아 폴더를 설치한다.

```sh
git clone https://github.com/kickbelldev/mshr
agy plugin install ./mshr/plugin-antigravity
```

**터미널에서 직접, 또는 Cursor 같은 다른 에이전트**: npm으로 설치한다.

```sh
npm install -g @mshr/cli     # 또는 pnpm add -g @mshr/cli
msh --version
```

설치 없이 한 번만 써 볼 때는 `npx @mshr/cli --help`.

다른 에이전트에게는 프로젝트에서 `msh skill >> AGENTS.md`처럼 규칙 파일에 사용법을 넣어 준다. 앱별 자세한 내용은 [플러그인 문서](docs/plugins.md), T3 Code는 `msh connect t3code`를 본다.

설치한 뒤에는 새 대화를 열고 평소처럼 말하면 된다. 에이전트가 그래프를 쓰고 실행한다.

> 로그인 오류를 고쳐 줘. 원인 조사, 수정, 테스트, 리뷰를 mshr로 나눠서 진행해.

## 처음 해 보기

[examples/quickstart](examples/quickstart)는 버그가 하나 있는 작은 장바구니 코드다. 고치기 → 문법 검사와 테스트 → 승인 순서로 그래프가 이미 짜여 있다.

```sh
git clone https://github.com/kickbelldev/mshr   # 이미 받았으면 건너뛴다
cp -R mshr/examples/quickstart msh-quickstart
cd msh-quickstart
```

**에이전트와 함께**: 이 폴더에서 Claude Code나 Codex를 열고 "mshr.yaml을 mshr로 실행해 줘"라고 한다. 에이전트가 코드를 고치고, 검사가 통과하면 승인할지 묻는다.

**터미널에서 직접** 에이전트 역할을 해 보면 안에서 무슨 일이 일어나는지 알 수 있다. npm으로 설치한 `msh`를 쓴다.

```sh
msh plan     # mshr.yaml을 검사하고 불러온다
msh run      # 뒤에서 시작하고 바로 돌아온다
msh wait     # 내가 나설 일이 생길 때까지 기다린다
msh next     # "합계 계산 고치기"를 받는다. 끝낼 때 쓸 명령도 함께 나온다
```

`src/cart.mjs`에서 `item.price`를 `item.price * item.count`로 고치고, `msh next`가 알려 준 `msh done fix --claim …` 명령에 한 일을 적어 실행한다. 고치지 않고 끝내면 테스트가 실패해 `fix`가 다시 돌아온다.

```sh
msh wait                 # 문법 검사와 테스트가 돌고, 승인을 기다린다
msh map --serve --open   # 브라우저에서 그래프를 보고 Approve를 누른다. Ctrl-C로 닫는다
msh wait                 # all nodes finished
msh run && msh wait      # 바뀐 것이 없으니 넷 다 cached로 끝난다
```

다른 모양의 그래프는 [예시 모음](examples/README.md)에 있다.

## 그래프 파일

프로젝트 루트의 `mshr.yaml`에 적는다. 노드는 세 종류다.

```yaml
version: 1
nodes:
  build:
    run: npm run build            # run: msh가 직접 실행한다
    inputs: ["src/**", package.json]
  review:
    agent: 바뀐 코드를 읽고 고칠 점을 찾아라.   # agent: 에이전트에게 맡긴다
    needs: [build]
  ship:
    approve: 배포할까요?           # approve: 사용자의 답을 기다린다
    needs: [review]
```

- `needs`: 먼저 끝나야 하는 노드. 서로 기대지 않는 노드는 동시에 돈다.
- `inputs`: 결과에 영향을 주는 파일. `run` 노드는 이것을 적어야 바뀌지 않았을 때 지난 결과를 쓴다.

재시도, 조건, 실행 중에 펼치기, 팀과 예산까지 모든 필드는 [그래프 파일 문서](docs/graph-file.md)에 있다.

## 자주 쓰는 명령

| 명령 | 하는 일 |
|---|---|
| `msh status` | 노드마다 한 줄로 지금 상태 |
| `msh map --serve --open` | 계속 갱신되는 실행 지도. 질문과 승인에 바로 답한다 |
| `msh map --open` | 지금 상태를 HTML 한 장으로 |
| `msh show <id> --log` | 노드 하나의 전체 출력 |
| `msh why <id>` | 왜 다시 돌았는지, 또는 왜 지난 결과를 썼는지 |
| `msh rerun <id> --note "..."` | 의견을 붙여 다시 맡긴다. 영향은 `msh impact --rerun <id>`로 먼저 본다 |
| `msh stop` | 돌고 있는 것을 모두 멈춘다. `msh run`으로 이어 간다 |
| `msh resume` | 새 대화에서 이어받을 때 볼 상황과 다음 행동 |
| `msh doctor` | 바뀐 파일 중 `inputs`에서 빠진 것 찾기 |
| `msh gc --dry-run` | 정리할 오래된 캐시 미리 보기. 옵션 없이 실행하면 지운다 |

전체 목록은 `msh --help`, 하나만 볼 때는 `msh <명령> --help`. 조회 명령은 `--json`도 받는다.

상태는 프로젝트의 `.mshr/`에 저장되고 git에는 올라가지 않는다. 좁은 창에서는 실행 지도가 [답할 것과 작업 목록](docs/images/run-map-narrow.png)부터 보여 준다.

## 더 읽기

- [예시 모음](examples/README.md)
- [그래프 파일](docs/graph-file.md): 노드와 그래프의 모든 필드, CI에서 쓰기
- [플러그인](docs/plugins.md): 앱마다 설치되는 것과 화면이 뜨는 곳
- 에이전트가 읽는 지침: [그래프 실행](skills/run-task-graph/SKILL.md) (`msh skill`), [기존 그래프 점검](skills/inspect-task-graph/SKILL.md) (`msh skill inspect`), [서브에이전트 연동](skills/run-task-graph/references/clients.md) (`msh skill clients`), [팀 운영](skills/run-task-graph/references/teams.md) (`msh skill teams`)
- [설계](docs/design.md)

## 패키지

| 패키지 | 설명 |
|---|---|
| [`@mshr/cli`](packages/cli) | `msh` 명령. 나머지는 모두 여기에 들어간다. |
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

저장소 작업 규칙은 [AGENTS.md](AGENTS.md), 배포 방법은 [docs/releasing.md](docs/releasing.md), 문서 목록은 [docs/README.md](docs/README.md)에 있다.

## 라이선스

MIT
