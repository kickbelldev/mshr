# @mshr/antigravity

[mshr](https://github.com/kickbelldev/mshr) 클라이언트 커넥터: agent 노드를 [Google Antigravity](https://antigravity.google) 서브에이전트(`invoke_subagent`)로 처리한다. 서브에이전트는 Antigravity 앱의 서브에이전트 패널과 CLI의 `/agents`에 보이고, 끝날 때 직접 `msh done`을 부른다. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh connect antigravity                     # .agents/agents/mshr-step{,-fast,-deep}.md
msh next --all --client antigravity --limit 2 --json   # 빈 슬롯 2개에 배정할 노드 + 노드마다 띄울 서브에이전트와 프롬프트
```

- 모델 등급: 정의 파일의 `model`로 정한다 (`fast` → `flash`, `deep` → `pro`, `default` → 리드와 같은 모델). 호출할 때는 등급에 맞는 정의를 선택한다.
- `msh connect` 전에는 내장 `self` 서브에이전트로 넘기고, 요청 등급은 `dispatch.model`에 표시하고 실제 모델은 선택된 에이전트 설정을 따른다. 단일 이름이나 `default` 항목으로 대체한 경우에도 요청 등급을 표시한다. 정확히 일치하는 등급별 정의는 자체 모델을 사용한다.
- `workspace`는 늘 `inherit`: 노드별 worktree는 msh가 관리하니 Antigravity의 `branch`는 쓰지 않는다.
- 서브에이전트는 리드의 명령 허용 목록과 샌드박스를 그대로 받는다. msh를 실행하고 프로젝트의 `.mshr/`에 쓸 수 있어야 한다.
- 클라이언트 자동 인식: `ANTIGRAVITY_AGENT` 환경 변수. 없으면 `--client antigravity`나 `MSHR_CLIENT=antigravity`.
- 플러그인: 저장소의 `plugin-antigravity/`가 같은 등급별 정의를 싣는다. 플러그인 에이전트를 직접 고를 때는 목록의 이름을 그대로 `--subagent`에 준다.
- `--subagent <type>`은 모든 노드에 같은 종류를 지정한다. `--subagent fast=quick,deep=expert,default=regular`로 등급별 종류를 지정할 수 있다. 빠진 등급은 `default` 항목, 프로젝트 정의, 내장 에이전트 순서로 선택한다.
- 리드 사용법: `msh skill clients`.

라이선스 MIT.
