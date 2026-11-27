# herdr · orca · t3code 어댑터를 mshr로 병렬 작업하며 남긴 기록

그래프: `graphs/adapters.yaml` (`msh -g adapters`). 세 갈래(probe → 에이전트 수정 → build/typecheck/test → 라이브 smoke)가 나란히 돌았다.
에이전트 노드는 헤드리스 러너 `sonnet`(`claude -p --model claude-sonnet-5-5 --output-format json --permission-mode acceptEdits`, max 2)와 `org.isolation: worktree`로 돌렸다.
작업 위치: cmux 세션이 같은 체크아웃(`~/dev/mshr`)에서 커밋 전 변경을 들고 작업 중이라, 별도 git worktree `~/dev/mshr-adapters`(detached HEAD, `HEAD:claude/project-thread-jb0mkj`로 push)에서 했다.

## 결과 (2026-11-26, 이 Mac)

| 도구 | 설치/실행 상태 | 단위 테스트 | 라이브 smoke |
|---|---|---|---|
| herdr | `herdr` CLI는 없고 새 CLI `hc`(herdr-core 0.1.22, `~/.local/bin/hc`). 서버 실행 중, 이 셸에서 바로 연결됨 | 4/4 | **SMOKE OK** |
| orca | Orca 1.4.278 (`/opt/homebrew/bin/orca`), `orca status --json` ok, 앱 실행 중 | 9/9 | **SMOKE OK** |
| t3code | 데스크톱 앱 + `t3` v0.1.13 CLI (`~/.local/bin/t3`, 사용자가 따로 설치). 앱의 서버에 연결됨, 페어링 불필요 | 8/8 | **SMOKE OK** (claude-haiku-5-5로 스레드 2턴) |

smoke 내용: spawn → 시작 명령의 `$VAR` 확장 확인(boot 표식) → send → 화면에서 결과 확인 → alive → close → (터미널형은) not alive.
t3code smoke는 임시 폴더를 프로젝트로 추가해 스레드를 시작하고, 두 번째 메시지까지 확인한 뒤 그 임시 프로젝트만 `t3 project remove --force`로 지웠다.

### 어댑터 변경 요약
- **term-herdr**: 옛 `herdr tab create / pane run` 가정을 버리고 `hc`로 다시 씀. `hc run --bg --json --name <유일 이름> --cwd <cwd> --no-parent -- sh -c "<cd && env … cmd>"`(hc run에 env 옵션 없음), JSON의 `address`(t3b 등)를 대상으로. send=`hc send`(붙여넣기+Enter), read=`hc read --json --lines N`의 `text`, alive=`hc get --json`의 `state === "live"`, close=`kill` 후 `rm`. **대상을 항상 명시**: `hc read/kill/rm/get`은 대상을 빼면 스스로 고르고, 이 Mac의 hc에는 사용자 자신의 터미널이 있다.
- **term-orca**: `--worktree path:<cwd>`가 Orca가 모르는 폴더면 `selector_not_found`라서 `active`로 재시도(명령줄이 cd하므로 폴더는 맞음), `MSHR_ORCA_WORKTREE`로 고정 가능. 응답 봉투 `{id, ok, result|error}`에서 handle/text를 읽음. 닫힌 터미널도 `show`는 ok:true로 남아서 alive는 `orphaned`/`connected`/`exitCause`로 판단.
- **term-t3code** (새 패키지, cli에 번들): 터미널이 아니라 스레드. spawn=`t3 project add <cwd>`(이미 있으면 무시) 후 `t3 thread start --title <name> --provider <id> --model <slug> --json <cwd> -`(첫 메시지 = `$MSHR_BOOT_FILE` 내용, stdin). 새 프로젝트에는 기본 모델이 없어서 provider/model은 항상 넘긴다: 에이전트 명령이 `claude…`면 `claudeAgent` + `claude-opus-5-5`, `codex…`면 `codex` + `gpt-6-astra`, 명령줄의 `--model`과 `MSHR_T3_PROVIDER`/`MSHR_T3_MODEL`이 우선. send=`thread send <id> -`, read=`thread show --json`의 메시지 텍스트, alive=show 성공 + 오류/닫힘 상태 아님, close=no-op.

### 터미널 모양 인터페이스가 스레드 도구(t3code)에 안 맞는 곳
- `command`를 실행하지 않는다. 에이전트 명령줄에서 provider/model만 읽고 나머지(`--permission-mode`, `--allowedTools` 등)는 버려진다. 권한은 T3 쪽 설정을 따른다.
- 멤버 env(`MSHR_MEMBER`, `MSHR_GRAPH` 등)가 에이전트 프로세스에 닿지 않는다. `MSHR_BOOT_FILE`만 어댑터가 직접 읽어 첫 메시지로 쓴다. 멤버가 `msh work --as <name>`을 부를 때 이름을 env가 아니라 부트 메시지 본문에서 알아야 한다.
- close할 방법이 없다(`thread stop/archive/interrupt` 없음). `msh members down` 뒤에도 스레드는 T3에 남는다. 프로젝트 삭제는 사용자 데이터라 어댑터가 하지 않는다.
- `read`가 "화면"이 아니라 메시지 목록이다. msh가 유휴 멤버를 깨우려고 화면 끝의 프롬프트를 보는 방식은 맞지 않는다. 대신 `thread show`의 `status`(running/idle/승인 대기)를 쓰는 편이 정확하다. 인터페이스에 `status()`가 있으면 좋겠다.
- 폴더 신뢰 질문은 없지만, 프로젝트 등록(`project add`)이라는 사용자 상태 변경이 spawn에 숨어 있다.
- `send`는 바쁜 스레드에 다음 턴으로 쌓인다. 터미널처럼 "입력 중 끼어들기"가 없다. msh의 리마인더가 여러 번 쌓일 수 있다.

## 비용
- 에이전트 노드 시도 수(이벤트 로그의 start): herdr-fix 3, orca-fix 6, t3-fix 6.
- 마지막 시도의 `total_cost_usd`: herdr-fix $0.22 (36초), orca-fix $0.25 (40초), t3-fix $0.35 (68초). 이전 시도의 로그는 덮어써져 남지 않아서, 전체는 대략 **$4 안팎**으로 추정한다 (시도 수 × 마지막 비용).
- t3 smoke의 실제 스레드(claude-haiku-5-5, 2턴) 비용은 T3 쪽에서 나가며 msh는 모른다.

## 헤드리스 러너 + worktree 격리 사용감
- 좋았다. 세 갈래가 정말로 나란히 돌았고, 에이전트가 각자 worktree에서 고친 내용이 `done` 시점에 프로젝트 폴더로 깨끗하게 들어왔다. 겹치는 파일이 없게 지시해서 충돌은 한 번도 없었다.
- 실패한 smoke/test를 `msh rerun <fix> --note "<실제 오류>"`로 돌려보내는 흐름이 잘 맞았다. 내가 한 일은 "실측 오류를 읽고 노트로 요약"뿐이었다.
- 러너가 직접 CLI를 실행하지 못하게 했으니(사용자 터미널 보호), 실측은 run 노드(probe/smoke)가 하고 에이전트는 그 출력만 읽는 구조가 안전했다.

## 마찰 목록

### A1. `msh rerun` 뒤의 `msh add`가 rerun을 지운다 (버그로 보임)
- 명령: `msh rerun orca-probe herdr-smoke && msh add orca-smoke ... && msh run`
- herdr-smoke는 다시 돌았는데 orca-probe는 `cached`로 남아 옛 결과("orca not installed")를 계속 보여 줬다. `msh rerun orca-probe`를 따로 한 번 더 해야 했다. 같은 그래프에 편집이 이어지면 앞선 rerun 표시가 사라지는 듯하다.

### A2. `inputs: []` + 빌드 요약이 같으면 테스트가 캐시된다 (사용자 실수지만 함정)
- 테스트 노드를 `needs: [x-build]`, `inputs: []`로 두었더니, 에이전트가 테스트 파일을 바꿔도 `tsc` 요약 줄이 같아서 `x-test`가 `cached`로 남았다. 그 사이 core 변경으로 herdr 테스트가 실제로는 깨져 있었는데 가려졌다. `inputs`에 `packages/term-x/src/**`를 넣은 뒤에야 드러났다.
- 바라는 것: 빌드 노드의 지문에 산출물(예: `outputs` 글롭) 해시를 쓰는 옵션, 또는 SKILL.md에 "테스트 노드에는 소스 glob을 inputs로" 경고.

### A3. 위쪽 노드가 다시 돌면 에이전트 노드도 다시 돈다 (비용)
- orca-probe를 다시 돌리자 orca-fix가 자동으로 다시 돌았다(새 probe 결과면 맞는 동작). 그런데 바로 이어 내가 `--note`로 rerun하니 한 번 더 돌았다. 에이전트 시도 6번 중 일부는 이렇게 겹친 실행이다. "위가 바뀌어 다시 돌 예정"인 에이전트 노드에 노트를 붙이면 한 번으로 합쳐 주면 좋겠다.

### A4. 시도별 비용이 남지 않는다
- 헤드리스 러너가 `--output-format json`으로 `total_cost_usd`를 내는데 msh는 이걸 요약에 쓰지 않고, 노드 로그는 시도마다 덮어써져 이전 비용을 알 수 없다. `msh status`/`msh show`에 시도 수와 누적 비용이 있으면 좋겠다.

### A5. 요약이 "마지막 줄"이라 smoke 결과가 가려진다
- t3-smoke의 요약이 `SMOKE OK`가 아니라 그 뒤의 정리 줄(`- removed scratch project …`)로 나왔다. 성공/실패 판정은 exit 코드로 맞지만 한눈에 안 보인다. (스크립트가 `SMOKE OK`를 마지막에 찍게 하면 되지만, `summary:` 정규식 같은 노드 옵션이 있으면 편하겠다.)

### A6. 같은 체크아웃을 두 세션이 쓰면 pull이 막힌다
- cmux 세션이 `~/dev/mshr`에서 커밋 전 변경을 들고 있어서 `git pull`이 "would be overwritten"으로 중단됐다. stash는 남의 변경을 건드리는 일이라 하지 않고 별도 worktree로 옮겼다. msh의 `isolation: worktree`는 멤버/헤드리스 노드용이라 **lead끼리**의 충돌은 막지 못한다. 여러 lead가 한 저장소를 쓰는 경우를 문서에 적으면 좋겠다.

### A7. 손으로 고친 곳
- herdr 단위 테스트의 기대 문자열 한 줄(core `commandLine`이 `sh -c`로 감싸게 바뀐 것 반영)은 에이전트를 다시 부르기엔 작아서 직접 고쳤다 (`packages/term-herdr/src/index.test.ts:60`).
- t3 provider id와 기본 모델은 smoke 오류("Pass modelSelection: the project has no default model…")를 보고 내가 t3 소스(`packages/contracts`)에서 찾아 노트로 넘겼다. 에이전트가 직접 찾을 수도 있었겠지만 probe에 그 파일이 없었다.

### (관찰) hc 안의 사용자 터미널
- 작업 중 hc의 기존 터미널 t34/t37/t38이 23:47:35 UTC에 `killed`로 끝났다. msh 이벤트 로그상 herdr smoke는 23:46:02–12, 23:49:28에 돌았고 그 사이에는 hc 호출이 없었다. 15초 뒤 새 zsh 터미널(t3g, t3h)이 생긴 것으로 보아 사용자 쪽에서 Ghostty/herdr를 다시 띄운 것으로 보인다. 어댑터는 자기가 만든 대상만 명시해 호출한다.

### (관찰) 전체 테스트 하나가 한 번 실패
- 커밋 전 `pnpm exec vitest run`이 한 번 `1 failed | 82 passed`였고, 바로 다시 돌린 세 번은 모두 83/83 통과했다. 실패한 테스트 이름은 출력을 걸러 보다가 놓쳤다. 타이밍에 기대는 테스트(멤버/worktree 계열, 1초 안팎)가 의심된다.
