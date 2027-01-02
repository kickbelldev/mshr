<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/brand/logo-dark.svg">
    <img src="assets/brand/logo-light.svg" alt="mshr" height="64">
  </picture>
</p>

<p align="center"><b>The agent drives. The graph pulls.</b><br>에이전트는 판단하고, 작업은 그래프가 끈다.</p>

<p align="center"><a href="README.md">English</a> · 한국어</p>

Claude Code, Codex 같은 AI 에이전트에게 여러 단계짜리 일을 맡길 때 쓰는 작업 그래프 런타임이다. 에이전트가 할 일과 순서를 파일 하나에 적으면, 명령어 `msh`가 그 순서대로 나란히 돌리고 어디까지 왔는지 화면으로 보여 준다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/run-map-dark.ko.png">
    <img src="docs/images/run-map-light.ko.png" alt="실행 지도: 작업 그래프와, 사용자가 답할 질문과 승인 요청" width="920">
  </picture>
</p>

## 어떻게 돌아가나

1. 평소처럼 에이전트에게 일을 맡긴다. 에이전트가 일을 작업으로 나눠 그래프 파일 `mshr.yaml`을 쓴다.
2. msh가 순서를 지키며 실행한다. 테스트와 빌드 같은 명령은 직접 돌리고, 조사·수정·리뷰처럼 판단이 필요한 작업은 에이전트에게 넘긴다.
3. 사용자는 실행 지도에서 진행을 보고, 질문과 승인 요청에 답한다.

실행 지도는 쓰던 에이전트의 앱 안이나 브라우저에서 열린다. 시험판 [데스크톱 앱](#데스크톱-앱-시험판)도 있다.

그래서 이런 점이 좋다.

- **기다리지 않는다.** 서로 기대지 않는 작업은 나란히 돌고, 앞 작업이 끝나면 다음 작업이 바로 시작한다.
- **같은 일을 두 번 하지 않는다.** 바뀐 파일과 관련된 작업만 다시 돌고, 나머지는 지난 결과를 쓴다.
- **실패하면 고칠 사람에게 돌아간다.** 테스트가 실패하면 그 출력을 붙여 코드를 고친 에이전트에게 다시 맡긴다.
- **작업마다 에이전트를 고른다.** 구현은 Claude Code, 리뷰는 Codex에 맡기거나, 쉬운 작업에만 가벼운 모델을 쓸 수 있다.
- **스킬은 한곳에 두고 모든 에이전트가 쓴다.** 스킬의 원본을 `.agents/skills`에 하나만 둔다. Codex는 그 자리를 읽고 Claude Code는 링크로 따라간다. 흩어진 스킬은 `msh skills gather`가 무엇을 할지 먼저 보여 준 뒤 모은다. 작업마다 필요한 스킬만 줄 수 있고, 플러그인의 스킬도 줄 수 있다.
- **일하면서 계획을 바꾼다.** 조사 결과에 따라 작업을 늘리거나, 도는 중에 그래프를 고칠 수 있다.

단계가 서로 기대거나, 여러 에이전트가 나눠 하거나, 고치고 검사하기를 되풀이하는 일에 어울린다. 금방 끝나는 일이나 명령 하나는 그냥 실행하는 편이 낫다.

> 상태: 0.x. 그래프 파일 형식과 명령은 1.0 전까지 바뀔 수 있다.

## 설치

Node.js 24 이상이 필요하다 (`node --version`으로 확인). 자동 테스트는 Linux에서 돌리고 배포 전에는 Mac에서도 돌린다. Windows는 아직 확인하지 않았다. msh에는 따로 만들 계정이나 API 키가 없다. 에이전트 작업은 이미 쓰고 있는 에이전트가 하고, 사용량도 그쪽에서 나간다.

플러그인에는 msh와 사용법이 함께 들어 있다.

**깔려 있는 앱에 한 번에**: npm으로 msh를 설치하고 `msh setup`을 실행한다. 이 컴퓨터에서 Claude Code, Codex(ChatGPT 데스크톱 포함), Antigravity를 찾아 각각 플러그인을 설치한다. 다시 실행하면 최신으로 맞추고, `--dry-run`을 붙이면 부를 명령만 먼저 보여 준다.

```sh
npm install -g @mshr/cli     # 또는 pnpm add -g @mshr/cli
msh setup
```

쓰는 앱 하나에만 설치해도 된다. 이때는 npm 설치가 필요 없다.

**Claude Code**: 대화창에 입력한다.

```
/plugin marketplace add kickbelldev/mshr
/plugin install mshr@mshr
```

**Codex, ChatGPT 데스크톱**: 터미널에서 실행한다.

```sh
codex plugin marketplace add kickbelldev/mshr
codex plugin add mshr@mshr
```

**Antigravity**: 터미널에서 실행한다.

```sh
agy plugin install https://github.com/kickbelldev/mshr/tree/main/plugin-antigravity
```

**터미널에서 직접, 또는 Cursor 같은 다른 에이전트**: npm으로 설치한다.

```sh
npm install -g @mshr/cli
msh --version
```

설치 없이 한 번만 써 볼 때는 `npx @mshr/cli --help`.

다른 에이전트에게는 프로젝트에서 `msh skill >> AGENTS.md`처럼 규칙 파일에 사용법을 넣어 준다. 앱별 자세한 내용은 [플러그인 문서](docs/plugins.ko.md), T3 Code는 `msh connect t3code`를 본다.

설치한 뒤에는 새 대화를 열고 평소처럼 말하면 된다. 에이전트가 그래프를 쓰고 실행한다.

> 로그인 오류를 고쳐 줘. 원인 조사, 수정, 테스트, 리뷰를 mshr로 나눠서 진행해.

## 처음 해 보기

[examples/quickstart-ko](examples/quickstart-ko)는 버그가 하나 있는 작은 장바구니 코드다. 고치기 → 문법 검사와 테스트 → 승인 순서로 그래프가 이미 짜여 있다.

```sh
git clone https://github.com/kickbelldev/mshr   # 이미 받았으면 건너뛴다
cp -R mshr/examples/quickstart-ko msh-quickstart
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

다른 모양의 그래프는 [예시 모음](examples/README.ko.md)에 있다.

## 데스크톱 앱 (시험판)

창 하나에서 일을 맡기고, 진행을 보고, 질문에 답하는 macOS 앱도 있다. 아직 내려받을 수 있는 설치 파일은 없어서, 지금은 소스에서 직접 빌드해야 한다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-map-dark.ko.png">
    <img src="docs/images/app-map-light.ko.png" alt="데스크톱 앱: 두 프로젝트에 맡긴 일의 목록과, 사용자의 답을 기다리는 질문이 있는 실행 지도" width="920">
  </picture>
</p>

- **앱에서 일을 맡긴다.** 할 일을 쓰고, 이끌 에이전트로 Claude Code나 Codex를 고른다. 기본으로는 시작하기 전에 계획을 먼저 보여 준다.
- **맡긴 일이 한 목록에 모인다.** 프로젝트별로 나뉘고, 프로젝트 하나에 저장소를 여러 개 담을 수 있다. 내가 답해야 하는 일은 맨 위로 올라온다.
- **에이전트가 지금 하는 일이 보인다.** 도는 작업마다 방금 한 일이 지도에 한 줄로 나온다. 작업을 누르면 한 일 전체나 로그를 볼 수 있다.
- **큰 수정은 작업 폴더 밖에서 한다.** 작은 수정은 작업 폴더에서 바로 하고, 큰 수정은 에이전트가 워크트리(worktree)를 따로 만들어서 한다. 워크트리에서 고친 것은 내가 확인하고 반영할 때 작업 폴더에 들어온다. 항상 워크트리에서 하게 할 수도 있다.
- **코딩이 아닌 일도 맡긴다.** 조사나 글쓰기는 폴더를 고르지 않아도 된다. 보고서와 표, 그림을 앱에서 보고 원하는 곳에 저장한다.
- **한 번 알아낸 것을 다음 에이전트도 안다.** 한 프로젝트의 에이전트는 노트와 파일을 담은 폴더를 함께 쓴다. 노트를 읽고 고치고 서로 이을 수 있고, 일이 바꾼 것은 되돌릴 수 있다.
- **코드를 보고 나서 반영한다.** 바뀌기 전과 후를 나란히 보고, 작업별로 나눠 볼 수도 있다. 줄 번호를 누르면 그 줄을 어떻게 고칠지 에이전트에게 말할 수 있다.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/app-code-dark.ko.png">
    <img src="docs/images/app-code-light.ko.png" alt="결과 탭: 에이전트가 고친 파일을 바뀌기 전과 후로 나란히 본 화면" width="920">
  </picture>
</p>

빌드하려면 Node.js 24 이상, pnpm, [Rust](https://rustup.rs)(stable), Xcode Command Line Tools가 필요하다. 맡긴 일은 이 컴퓨터에 깔려 있는 `claude`나 `codex` 명령이 한다. 처음 빌드는 몇 분 걸린다.

```sh
git clone https://github.com/kickbelldev/mshr && cd mshr   # 이미 받았으면 clone은 건너뛴다
pnpm install --frozen-lockfile
pnpm --filter @mshr/desktop start
```

일을 이끄는 에이전트는 매번 묻지 않고 파일을 고치고 그래프에 적힌 명령을 돌린다. 자세한 내용은 [앱의 README](packages/desktop/README.md)에 있다.

## 그래프 파일

프로젝트 루트의 `mshr.yaml`이다. 보통은 에이전트가 쓰지만 직접 쓰거나 고쳐도 된다. 작업 하나가 노드 하나이고, 노드는 세 종류다.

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

재시도, 조건, 실행 중에 펼치기, 팀과 예산까지 모든 필드는 [그래프 파일 문서](docs/graph-file.ko.md)에 있다.

## 자주 쓰는 명령

그래프를 돌리는 명령은 에이전트가 알아서 부른다. 직접 확인하거나 끼어들 때는 이것들을 쓴다.

| 명령 | 하는 일 |
|---|---|
| `msh status` | 노드마다 한 줄로 지금 상태 |
| `msh map --serve --open` | 계속 갱신되는 실행 지도. 질문과 승인에 바로 답한다 |
| `msh show <id> --log` | 노드 하나의 전체 출력 |
| `msh why <id>` | 왜 다시 돌았는지, 또는 왜 지난 결과를 썼는지 |
| `msh rerun <id> --note "..."` | 의견을 붙여 다시 맡긴다. 영향은 `msh impact --rerun <id>`로 먼저 본다 |
| `msh stop` | msh가 돌리는 것을 모두 멈춘다. `msh run`으로 이어 간다. 에이전트가 띄운 서브에이전트는 그 앱에서 멈춘다 |
| `msh resume` | 새 대화에서 이어받을 때 볼 상황과 다음 행동 |

전체 목록은 `msh --help`, 하나만 볼 때는 `msh <명령> --help`. 좁은 창에서는 실행 지도가 [답할 것과 작업 목록](docs/images/run-map-narrow.ko.png)부터 보여 준다.

## 저장하는 것

실행 기록과 캐시는 프로젝트의 `.mshr/`에 두고, git에는 올라가지 않는다. 최근에 쓴 프로젝트와 거기서 마지막으로 쓴 그래프는 `~/.local/state/mshr/`에 적는다. 데스크톱 앱에서 맡긴 일의 기록도 여기에 둔다. 오래된 캐시는 `msh gc --dry-run`으로 미리 보고 `msh gc`로 지운다.

`run` 노드의 명령은 내 컴퓨터에서 내 권한으로 실행된다. 남이 준 그래프 파일은 실행하기 전에 읽어 본다.

## 더 읽기

- [예시 모음](examples/README.ko.md)
- [그래프 파일](docs/graph-file.ko.md): 노드와 그래프의 모든 필드, CI에서 쓰기
- [플러그인](docs/plugins.ko.md): 앱마다 설치되는 것과 화면이 뜨는 곳
- 에이전트가 읽는 지침: [그래프 실행](skills/run-task-graph/SKILL.md) (`msh skill`), [기존 그래프 점검](skills/inspect-task-graph/SKILL.md) (`msh skill inspect`), [서브에이전트 연동](skills/run-task-graph/references/clients.md) (`msh skill clients`), [팀 운영](skills/run-task-graph/references/teams.md) (`msh skill teams`)
- [설계](docs/design.md): 동작 원리와 [패키지 구성](docs/design.md#7-언어와-패키지-구성)

## 개발

```sh
git clone https://github.com/kickbelldev/mshr && cd mshr
pnpm install --frozen-lockfile
pnpm verify       # 빌드 → 플러그인 번들 갱신 → 테스트
pnpm typecheck
export PATH="$PWD/bin:$PATH"   # 저장소의 msh를 바로 쓰기
```

저장소 작업 규칙은 [AGENTS.md](AGENTS.md), 배포 방법은 [docs/releasing.md](docs/releasing.md), 문서 목록은 [docs/README.ko.md](docs/README.ko.md)에 있다.

## 라이선스

MIT
