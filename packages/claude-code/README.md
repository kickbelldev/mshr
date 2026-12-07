# @mshr/claude-code

[mshr](https://github.com/kickbelldev/mshr) 클라이언트 커넥터: agent 노드를 Claude Code 서브에이전트(Agent 도구)로 처리한다. 작업이 백그라운드 프로세스가 아니라 Claude Code 세션 안에서 보이고, 서브에이전트가 끝날 때 직접 `msh done`을 부른다. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh connect claude-code                       # .claude/agents/mshr-step.md (플러그인 없이 쓸 때)
msh next --all --client claude-code --limit 2 --json    # 빈 슬롯 2개에 배정할 노드 + 노드마다 Agent 호출 인자
```

- 모델 등급: `model: fast` → haiku, `deep` → opus, `default`(생략) → 리드와 같은 모델. 모델 이름을 직접 쓰면 이름에 든 계열(haiku/sonnet/opus)로 맞춘다.
- 서브에이전트 종류: 리드가 준 `--subagent`(예: 플러그인이 싣는 `mshr:mshr-step`, 리드의 Agent 도구 목록에 보일 때) → 프로젝트의 `.claude/agents/mshr-step.md`(`mshr-step`) → `general-purpose` 순. 세션에 어떤 플러그인이 등록됐는지는 msh가 알 수 없어 짐작하지 않는다.
- 리드 사용법: `msh skill clients`.

라이선스 MIT.
