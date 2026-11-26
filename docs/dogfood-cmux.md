# cmux 어댑터를 mshr로 만들며 남긴 사용 마찰 기록

작업: `packages/term-cmux`를 실제 cmux CLI에 맞추는 일을 `msh`로 진행했다 (그래프: `graphs/cmux-adapter.yaml`).
기준: `skills/mshr/SKILL.md`만 보고 일반 사용자처럼 쓴다. 소스를 봐야 했던 곳도 마찰로 적는다.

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
