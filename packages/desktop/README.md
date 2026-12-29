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
  - `changes.ts`: 맡긴 일이 바꾼 코드. `src/scene.rs`의 `Changes`와 짝이고, `changes.fixture.json`을 양쪽 테스트가 함께 읽는다.

## 맡긴 일

요청 하나마다 이름 있는 그래프(`ask-…`) 하나와 화면 없이 도는 리드(`claude -p` 또는 `codex exec`) 하나가 생긴다. 기록은 `<상태 폴더>/desktop/<이름>.json`과 `.jsonl`에 있고, 앱을 닫아도 리드는 계속 돈다. 사용자의 답이나 말은 같은 대화를 이어서 전한다. 리드가 도는 동안 쓴 말은 그 차례가 끝나면 보낸다.

"Show me the plan before starting"을 켜면 리드는 계획만 세우고 멈춘다. 사용자가 시작하라고 하면 같은 대화를 이어 일을 시작한다. 계획만 세우는 것은 리드에게 하는 부탁이고, mshr가 막는 것은 아니다.

리드는 묻지 않고 그 폴더의 파일을 고치고 `msh`를 부른다. `msh`가 그래프에 적힌 명령을 돌리므로 셸을 쓰는 것과 같다.

## 바뀐 코드

앱에서 맡긴 일이면 위쪽 단추(⌘D)로 그 일이 바꾼 파일과 줄을 본다. 맡길 때의 파일 내용과 견주므로 이미 고치고 있던 것은 나오지 않고, 도중에 커밋해도 그대로 보인다. 일이 끝나 쉬는 동안에는 끝났을 때의 내용에 멈춰 있다.

왼쪽이 맡길 때, 오른쪽이 지금이고, 바뀐 곳끼리 띠로 잇는다. 파랑은 바뀐 줄, 초록은 더한 줄, 회색은 뺀 줄이고, 바뀐 줄 안에서는 바뀐 단어를 더 진하게 칠한다. F7과 Shift+F7로 바뀐 곳을 차례로 찾아가며, 한 파일이 끝나면 다음 파일로 넘어간다. 길게 이어지는 그대로인 줄은 접혀 있고 누르면 펼쳐진다. 파일 이름 옆 단추로 한 줄로 늘어놓아 볼 수도 있고, 창이 좁거나 한쪽에만 글이 있으면 저절로 그렇게 보인다.

- 에이전트들이 한 폴더에서 함께 일해서 어느 작업이 바꿨는지는 나누지 못한다. 일이 도는 동안 다른 일이나 사용자가 고친 것도 함께 보인다.
- Git 저장소가 아니면 단추가 없다. `.gitignore`에 적힌 파일과, Git에 넣지 않은 4MB 넘는 파일은 견주지 않는다.
- 두 내용은 Git 트리로만 남긴다. 사용자의 인덱스, HEAD, 브랜치는 건드리지 않는다. 가리키는 ref가 없어, 오래된 일은 `git gc`가 치우면 단추가 사라진다.

## 검사

```sh
pnpm exec vitest run packages/desktop
cd packages/desktop && cargo test
```

CI는 아직 Rust 쪽을 빌드하지 않는다.
