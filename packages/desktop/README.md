# mshr 데스크톱 앱 (시험판)

일을 맡기고, 진행을 보고, 물음에 답하는 앱이다. 창은 Rust와 [gpui](https://crates.io/crates/gpui)로 그린다. npm에는 올리지 않는다.

## 실행

Node.js 24 이상과 Rust(stable)가 필요하다. macOS에는 Xcode Command Line Tools가 있으면 된다.

```sh
pnpm install --frozen-lockfile
pnpm --filter @mshr/desktop start            # 저장소에서 바로 띄운다
pnpm build && pnpm --filter @mshr/desktop app  # macOS: packages/desktop/dist/mshr.app을 만든다
```

폴더를 붙여 띄우면(`cargo run -- ~/work/shop`) 그 프로젝트의 지도부터 연다.

## 구조

- `src/` (Rust): 그리기, 스크롤과 배율, 글 입력만 한다. 무엇을 보일지는 정하지 않는다.
- `bridge/` (Node, `dist/bridge.mjs` 하나로 묶는다): `msh mcp`를 띄워 지도와 작업 목록을 읽고, 화면 한 장(`Scene`)과 왼쪽 목록(`Desk`)을 계산해 표준 출력에 한 줄씩 쓴다. 배치, 문구, 상태는 `packages/ui/app`의 함수를 그대로 쓴다.
  - `scene.ts`: 지도 한 장. `src/scene.rs`의 모양과 짝이고, `scene.fixture.json`을 양쪽 테스트가 함께 읽는다.
  - `works.ts`: 왼쪽 목록. `mshr_map_runs`의 실행에 앱에서 맡긴 요청을 합친다.
  - `requests.ts`: 앱에서 맡긴 요청과 그 리드 에이전트.
  - `skills.ts`: 스킬 화면. 스킬을 찾고 모으고 저장하는 일은 `packages/core`의 `skill-places.ts`와 `skill-moves.ts`를 부른다.

## 맡긴 일

요청 하나마다 이름 있는 그래프(`ask-…`) 하나와 화면 없이 도는 리드(`claude -p` 또는 `codex exec`) 하나가 생긴다. 기록은 `<상태 폴더>/desktop/<이름>.json`과 `.jsonl`에 있고, 앱을 닫아도 리드는 계속 돈다. 사용자의 답이나 말은 같은 대화를 이어서 전한다. 리드가 도는 동안 쓴 말은 그 차례가 끝나면 보낸다.

"Show me the plan before starting"을 켜면 리드는 계획만 세우고 멈춘다. 사용자가 시작하라고 하면 같은 대화를 이어 일을 시작한다. 계획만 세우는 것은 리드에게 하는 부탁이고, mshr가 막는 것은 아니다.

리드는 묻지 않고 그 폴더의 파일을 고치고 `msh`를 부른다. `msh`가 그래프에 적힌 명령을 돌리므로 셸을 쓰는 것과 같다.

## 스킬

왼쪽 아래 Skills에서 이 컴퓨터의 스킬을 프로젝트, 저장소, 개인, 플러그인으로 나눠 본다. 에이전트 하나의 폴더에만 있는 것은 맨 위에 모아 두고, 무엇을 옮길지 보인 뒤 사용자가 누르면 `.agents/skills`로 모은다. 다른 자리의 스킬을 프로젝트에 넣을 수도 있다.

새 스킬은 직접 쓰거나 에이전트에게 시킨다. 에이전트가 쓴 것은 사용자가 읽고 Save를 눌러야 쓰인다.

요청 창에는 프로젝트의 스킬이 미리 골라져 있다. 고른 스킬은 기록에 남고 리드의 첫 말에 들어간다. 어느 작업에 줄지는 리드가 정해 그래프의 `skills`에 적는다. 받은 스킬은 작업의 상세에 보인다. 리드에게는 `MSHR_DESKTOP`을 주어, 사용자가 보지 않는 사이에 `msh skills`로 스킬을 저장하거나 옮기지 못하게 한다.

## 검사

```sh
pnpm exec vitest run packages/desktop
cd packages/desktop && cargo test
```

CI는 아직 Rust 쪽을 빌드하지 않는다.
