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

### (환경) cmux 미설치
- 이 Mac에 cmux가 없었다. `brew install --cask cmux`가 Claude Code 자동 모드 권한 검사에 막혀 사용자 설치를 기다렸다. mshr 문제는 아니지만, `--term cmux`를 쓸 때 `cmux`가 PATH에 없으면 msh가 어떤 메시지를 주는지는 아래에서 확인한다.
