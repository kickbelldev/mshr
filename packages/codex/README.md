# @mshr/codex

[mshr](https://github.com/kickbelldev/mshr) 클라이언트 커넥터: agent 노드를 Codex 서브에이전트로 처리한다. 서브에이전트는 Codex 앱과 CLI(`/subagents`)에 스레드로 보이고, 끝날 때 직접 `msh done`을 부른다. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh connect codex                        # .codex/agents/mshr_step{,_fast,_deep}.toml
msh next --all --client codex --limit 2 --json     # 빈 슬롯 2개에 배정할 노드 + 노드마다 띄울 에이전트 종류와 메시지
```

- 모델 등급: 등급마다 사용자 정의 에이전트를 따로 둔다 (`fast` → 추론 강도 low, `deep` → high). 서브에이전트를 띄울 때 모델을 고르는 기능이 버전에 따라 막혀 있다는 보고가 있어서다.
- `msh connect` 전에는 내장 `worker` 에이전트로 넘긴다 (등급은 `reasoning_effort` 힌트로만 전달). `--subagent <type>`을 주면 그 에이전트를 쓰며, 등급이 있으면 `reasoning_effort`도 함께 넘긴다.
- 서브에이전트는 리드의 샌드박스와 승인 설정을 그대로 받는다. msh가 프로젝트의 `.mshr/`에 쓸 수 있어야 한다.
- `--subagent <type>`은 모든 노드에 같은 종류를 지정한다. `--subagent fast=quick,deep=expert,default=regular`로 등급별 종류를 지정할 수 있다. 빠진 등급은 `default` 항목, 프로젝트 정의, 내장 에이전트 순서로 선택한다.
- 리드 사용법: `msh skill clients`.

라이선스 MIT.
