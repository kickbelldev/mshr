# cmux 어댑터를 mshr로 만들며 남긴 사용 마찰 기록

작업: `packages/term-cmux`를 실제 cmux CLI에 맞추는 일을 `msh`로 진행했다 (그래프: `graphs/cmux-adapter.yaml`).
기준: `skills/run-task-graph/SKILL.md`만 보고 일반 사용자처럼 쓴다. 소스를 봐야 했던 곳도 마찰로 적는다.

## 마찰 목록

> 1–3번은 07581c8에서 고쳤다: 이름 붙은 그래프(`msh plan <file> -g <name>`, `msh -g <name> ...`, `MSHR_GRAPH`), 다른 파일로 덮어쓸 때 `--replace` 요구, 명령별 `--help`, 도움말의 `--term`에 cmux/herdr/orca 표시, 실패 요약에 "not found" 줄 포함.

### 1. 그래프를 하나만 올릴 수 있다
- 명령: `msh plan graphs/cmux-adapter.yaml`
- 저장소에 이미 `mshr.yaml`(자체 검증 그래프)이 있는데, 다른 그래프를 plan하면 `.mshr/` 상태가 통째로 바뀐다. 두 그래프를 나란히 두거나 이름으로 고를 수 없다. 다시 `msh plan`(기본 `mshr.yaml`)을 하면 이번 작업의 캐시와 진행 상태가 사라진다.
- 바라는 것: `msh plan <file> --name cmux` 또는 `--state-dir`처럼 그래프별 상태 분리.

### 2. 하위 명령 도움말이 없다
- 명령: `msh plan --help`
- 전체 도움말이 그대로 나온다. 하위 명령별 옵션(예: `members up`의 `--term`에 어떤 값이 오는지)을 알 수 없다. 도움말의 `members up` 줄에는 `[--term tmux]`만 있어서 cmux/herdr/orca 어댑터가 있다는 사실이 드러나지 않는다.

### 3. 실패한 run 노드 요약이 비어 있다
- 명령: `msh show probe-cli` → `summary: exit 1`만 표시
- 출력을 파일로 돌리는 노드라서 로그가 비어 있다(내 그래프 탓이 크다). 그래도 "어느 명령이 실패했는지"를 알려면 노드를 여러 개로 쪼개야 한다. 실패 시 마지막으로 실행한 명령이나 stderr 끝부분을 따로 남겨 주면 좋겠다.

### 4. `msh plan --help`에 `-g`가 안 나온다 (07581c8 이후)
- 명령: `msh plan --help` → `msh plan [file|-] [--replace]`만 표시
- `-g`는 전역 옵션이라 `msh --help` 6번째 줄에만 있다. 이름 붙은 그래프를 쓰려는 사람은 `plan`의 도움말을 먼저 볼 텐데 거기서 길을 못 찾는다.

### 5. 고치기 전 상태는 `--replace` 없이 덮어써졌다
- 명령: 기본 상태에 cmux 그래프가 올라가 있는 채로 `msh plan` (mshr.yaml)
- `--replace` 없이 바로 바뀌었다. 07581c8 이전에 만들어진 상태에는 원본 파일 정보가 없어서 그런 듯하다. 이전 상태에서 넘어올 때만 생기는 일이라 영향은 작다.

### 6. 실패 안내의 복사용 명령에 `-g`가 빠진다
- 명령: `msh -g cmux-adapter show probe-json` → 마지막 줄 `full output: msh show probe-json --log`
- `wait`의 `inspect: msh show <id> --log`, `next`의 `when finished: msh done ...`도 마찬가지다. 이름 붙은 그래프에서 이 줄을 그대로 복사하면 기본 그래프에 대고 실행된다. 나는 `export MSHR_GRAPH=cmux-adapter`로 피했다.
- 바라는 것: 이름 붙은 그래프에서는 안내 명령에 `-g <name>`을 붙여 출력.

### 7. 이미 실패한 노드가 `msh wait`를 계속 깨운다
- 명령: `msh done fix-adapter ...` 뒤 `msh wait --timeout 240` → 바로 `a node failed`
- probe-json은 소켓 문제로 실패한 채 두기로 했는데(그 뒤 노드는 `msh dep`으로 떼어 냄), build가 도는 동안 `wait`가 그 오래된 실패 때문에 즉시 돌아온다. 결과적으로 `wait`를 세 번 불러야 했다. 새로 생긴 실패에만 깨어나면 좋겠다.

### 8. 그래프 파일과 실제 그래프가 따로 논다
- `msh dep fix-adapter --needs probe-cli`로 바꾼 의존이 `graphs/cmux-adapter.yaml`에는 반영되지 않는다. 파일을 고쳐 다시 `msh plan`하니 캐시는 그대로 살았지만(에이전트 노드 요약 포함, 좋았다), 직후 `msh status`는 `9 pending`으로 보여서 다 날아간 줄 알았다. `msh run` 뒤에야 `cached`로 바뀌었다.
- 바라는 것: plan 직후 status에 "캐시 있음"을 표시하거나, 편집 명령이 원본 파일도 고치는 옵션.

### 9. 원인이 보이는 실패 요약 (07581c8 효과 확인)
- smoke 실패 시 `msh wait` 출력에 `SMOKE FAILED: ...`와 cmux의 `액세스 거부됨` 줄이 바로 보였다. 3번이 고쳐진 효과다. `msh show`를 따로 열 필요가 없었다.

### (환경) cmux 소켓 접근 모드
- `cmux ping` → `Error: ERROR: 액세스 거부됨 - cmux 내부에서 시작된 프로세스만 연결할 수 있습니다`. `cmux socket-status --json`: `configured_mode: cmuxOnly`.
- Remote Control 셸은 cmux 밖이라 split 생성·send·read가 모두 막혔다. 설정은 바꾸지 않았다. 라이브 확인은 cmux 안에서 새로 띄운 세션이 이어서 한다 (`docs/cmux-handoff.md`).
- mshr 입장의 마찰: `msh members up --term cmux`를 cmux 밖에서 부르면 같은 오류가 나야 한다. lead가 cmux 안에서 돌아야 한다는 점을 어댑터 주석과 `attachHint`, 문서에 적어야 한다.

### (환경) cmux 미설치
- 이 Mac에 cmux가 없었다. `brew install --cask cmux`가 Claude Code 자동 모드 권한 검사에 막혀 사용자 설치를 기다렸다. mshr 문제는 아니지만, `--term cmux`를 쓸 때 `cmux`가 PATH에 없으면 msh가 어떤 메시지를 주는지는 아래에서 확인한다.

## cmux 안에서 이어서 한 기록 (2026-11-27)

### 10. 성공한 run 노드의 upstream 요약이 `exit 0`뿐이다
- 명령: `msh next` (member-trial) → `smoke (succeeded): exit 0`
- `msh status`는 같은 노드를 `SMOKE OK`로 보여 주는데, 아래 agent 노드에 넘어가는 요약은 `exit 0`이다. agent 노드가 읽는 쪽이 정보가 더 적다.

### 11. 멤버 명령의 `$(cat "$MSHR_BOOT_FILE")`가 빈 문자열로 풀렸다 (제품 버그, 고침)
- 명령: `msh members up --term cmux ... --agent 'claude ... "$(cat "$MSHR_BOOT_FILE")" ...'`
- 멤버 split 화면: `cat: : No such file or directory`. 어댑터는 `cd X && env K=V <cmd>`를 대화형 셸에 입력하는데, 셸은 `<cmd>` 안의 `$VAR`와 `$(..)`를 `env`가 적용되기 **전에** 푼다. claude가 boot 프롬프트 없이 떴다.
- 가짜 바이너리 단위 테스트와 smoke(`echo hello-$MSHR_SMOKE`를 자식 bash 안에서 실행)로는 잡히지 않았고, 실제 멤버를 띄워서야 드러났다.
- 고침: core `commandLine`을 `cd X && env K=V sh -c '<cmd>'`로 바꿨다(cmux·orca 공통). `packages/core/src/terminal.test.ts`는 실제 `sh`로 `$(cat "$VAR")` 확장을 검증하고, smoke에는 `echo "boot-$MSHR_SMOKE-mshr"` 단계를 넣었다.
- 독립 리뷰(opus): 막는 문제 없음. bash·zsh·dash에서 따옴표·`$`·백틱·여러 줄 boot 파일 확인. 남은 제약: env가 있으면 `--agent` 문자열을 `/bin/sh`가 해석하므로 bash/zsh 전용 문법(`<(..)`, `$(<f)`)은 안 된다. fish 바깥 셸에서는 작은따옴표 안의 `\\`·`\'`가 바뀔 수 있다(미검증).
- 그래프 처리: `msh add fix-env --agent ... --needs fix-live` 다음에 `msh dep build --needs install,fix-live,fix-env`를 실행했고, build·test·typecheck·smoke가 다시 돌았다(테스트 59개, SMOKE OK).

### 12. 다른 프로젝트로 옮겨 가면 `MSHR_GRAPH`가 엉뚱한 오류를 낸다
- 명령: `export MSHR_GRAPH=cmux-adapter` 상태에서 `cd ~/dev/mshr-cmux-trial && msh members up ...`
- 출력: `msh: no .mshr/ found. run \`msh plan <file>\` first`. 그런데 `.mshr/`는 있다. 없는 것은 이름 붙은 그래프 `cmux-adapter`다.
- 바라는 것: `named graph "cmux-adapter" (from MSHR_GRAPH) not found in <root>`처럼 원인과 출처를 밝히는 오류.

### 13. cmux 멤버의 PATH에 msh가 없다
- 멤버의 마지막 보고: "msh wasn't on PATH, so I ran it from ~/dev/mshr/bin/msh".
- cmux split은 cmux 앱 환경에서 새 로그인 셸로 뜨므로 lead 셸의 `PATH`(`export PATH=~/dev/mshr/bin:$PATH`)를 물려받지 않는다. 이번에는 멤버가 알아서 찾았지만, 못 찾으면 멤버 루프 전체가 멈춘다. `--allowedTools "Bash(msh:*)"`도 절대 경로 호출에는 맞지 않는다(이번에는 auto 모드라 통과).
- 바라는 것: boot 프롬프트에 msh의 절대 경로를 적거나, 멤버 env에 `MSHR_BIN`이나 `PATH`를 넘기기. 고치지 않고 기록만 했다.

### 14. 같은 신뢰 질문으로 `msh wait`가 거듭 깨어난다 (7번과 같은 계열)
- 명령: 멤버를 다시 띄운 뒤 `msh wait --timeout 100`을 반복
- 사람이 답할 때까지 `the team setup needs a decision (see signals)`가 세 번 연속 돌아왔다. 신호는 하나이고 내가 할 수 있는 일도 없다(사람이 답해야 한다). 처음 한 번만 알리고, 그 뒤에는 새 신호가 생기거나 상태가 바뀔 때만 깨어나면 좋겠다.
- 좋았던 점: `msh org`가 화면을 읽고 `[waiting for a person: Yes, I trust this folder]`로 정확히 짚었다. cmux `read-screen`으로도 신뢰 질문 감지가 된다.

### 15. `node --test` 노드의 요약이 `ℹ duration_ms 50.54`다
- 명령: `msh status` (trial) → `test-slug succeeded ℹ duration_ms 50.541875`
- 마지막 줄을 요약으로 쓰다 보니 정보가 없는 줄이 걸렸다. `ℹ pass 1` / `ℹ fail 0` 같은 줄을 고르면 좋겠다.

### 16. 위쪽을 다시 돌리면 claim해 둔 agent 노드가 조용히 ready로 돌아간다
- 명령: `msh next`(member-trial claim) → `msh add fix-env ...`, `msh dep build ...` → `msh wait` → `agent node ready`
- 맞는 동작이지만 claim이 풀렸다는 안내가 없다. 다시 `msh next`를 불러야 했다.

### 17. `msh add`/`msh dep`로 바꾼 그래프가 파일에 남지 않는다 (8번과 같음)
- 이번에도 `fix-live`와 `fix-env`를 추가하고 build의 needs를 바꿨지만 `graphs/cmux-adapter.yaml`에는 반영되지 않았다. 파일에는 처음 계획만 남는다.

### (환경) cmux 동작 메모
- `close-surface`는 비동기다. 돌아온 직후 `list-panels`에는 그 surface가 잠깐 남아 보이지만, `read-screen`은 이미 `not_found`를 낸다.
- 기본 `new-split`도 포커스를 옮기지 않았다(호출 전후 `identify --json`의 focused가 `surface:1000000000`로 같음). 어댑터는 `--focus false`를 명시한다.

## 최종 보고

### cmux 0.65.2 CLI가 실제로 돌려준 것
| 명령 | 출력 |
|---|---|
| `cmux ping` | `PONG` |
| `cmux new-split down --command "echo probe"` | `OK surface:1000000001 workspace:1000000000` |
| `... --id-format both` | `OK surface:1000000002 (461AAD51-…) workspace:1000000000 (96079B3A-…)` |
| `cmux list-panels` | `* surface:1000000000  terminal  [focused]  "<title>"` (한 줄에 하나, `--json` 없음) |
| `cmux list-panels --id-format both` | `* surface:1000000000 A1215D3B-…  terminal  [focused]  "<title>"` |
| `cmux read-screen --surface <ref> --lines 3` | 화면 텍스트, exit 0 |
| 닫힌 surface에 `read-screen` | `Error: not_found: Surface not found for the given surface_id`, exit 1 |
| `cmux close-surface --surface <ref> --force` | `OK surface:N workspace:N` |
| 이미 닫힌 surface에 `close-surface` | `Error: Surface ref not found: surface:N`, exit 1 |
| `cmux identify --json` | `caller`/`focused`에 `pane_ref`, `surface_ref`, `tab_ref`, `window_ref`, `workspace_ref`. `version: 0.65.2` |
| `cmux capabilities` | JSON, `access_mode: cmuxOnly` |

- 결론: `new-split` 출력에는 pane ref가 없고, surface가 workspace보다 앞에 온다. 첫 `surface:N`을 고르는 `parseSurface`가 맞다. ref는 앱이 실행 중인 동안 단조 증가하며 바뀌지 않으므로 `--id-format both`는 쓰지 않는다. `alive = read-screen 성공`이 맞다.

### 어댑터·core 변경
- `packages/term-cmux/src/index.ts`: `new-split`에 `--focus false`를 명시하고, 주석에 실측 출력과 닫힌 surface 오류를 적었다.
- `packages/core/src/terminal.ts`: `commandLine`을 `cd X && env K=V sh -c '<cmd>'`로 바꿨다(11번).
- 테스트: `packages/term-cmux/src/index.test.ts`에 실측 출력 문자열을 넣고 기대 명령줄을 갱신했다. `packages/core/src/terminal.test.ts`를 새로 만들었다. `scripts/cmux-smoke.mjs`에는 boot 확장 단계를 넣었다.
- 그래프: `fix-live`와 `fix-env` agent 노드를 `msh add`로 추가했다. 11개 노드 모두 끝났다.

### smoke
```
- spawn -> surface:1000000005 (두 번째 실행에서는 다음 ref)
- alive after spawn: true
- read: boot-1-mshr found ($VAR in the command expanded after env)
- send: echo hello-$MSHR_SMOKE-mshr
- read: hello-1-mshr found (env reached the split)
- close
- alive after close: false
SMOKE OK
```

### member-trial (`~/dev/mshr-cmux-trial`, 팀 `text`, 역할 `dev`, 멤버 1명, claude sonnet 5.5)
- 결과: 4/4 노드 성공(impl-slug, test-slug, impl-wrap, test-wrap). 멤버가 두 agent 노드를 차례로 받아 약 42초 만에 끝냈다. `node --test` 2/2 통과, 바뀐 파일은 `src/slug.js`와 `src/wrap.js`뿐이다.
- `--term cmux`는 trial 폴더에서도 바로 찾아졌다. 어댑터 파일 경로를 넘길 필요가 없었다.
- 개입: (1) 첫 기동에서 boot 프롬프트가 비는 버그(11번)를 발견해 `msh members down` 뒤 고치고 다시 띄웠다. (2) 폴더 신뢰 질문에 사람이 한 번 답했다. (3) 멤버가 PATH에 없는 msh를 절대 경로로 찾아 썼다(13번). 그 밖에 lead가 멤버에게 따로 말을 걸 일은 없었다.
- `msh members down`이 split을 닫았다.

### 마찰 순위 (영향 큰 순)
1. **11** 멤버 명령의 변수 확장 순서 버그. 멤버가 일을 못 받는다. 고침.
2. **13** cmux 멤버의 PATH에 msh가 없음. 멤버가 못 찾으면 루프가 멈춘다. 미수정.
3. **12** `MSHR_GRAPH`가 남아 있을 때 오해를 부르는 `no .mshr/ found`.
4. **7·14** 이미 알린 실패나 신호로 `msh wait`가 거듭 깨어남.
5. **6** 이름 붙은 그래프에서 안내 명령에 `-g`가 빠짐.
6. **8·17** 편집 명령이 그래프 파일에 반영되지 않음. plan 직후 status가 pending으로 보임.
7. **15·10** 요약 줄 선택(`ℹ duration_ms`, upstream의 `exit 0`).
8. **16** claim이 조용히 풀림.
9. **4** `plan --help`에 `-g`가 없음.
10. **5** 예전 상태를 `--replace` 없이 덮어씀(마이그레이션 때 한 번만 생김).
