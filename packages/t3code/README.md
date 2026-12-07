# @mshr/t3code

[mshr](https://github.com/kickbelldev/mshr) 클라이언트 커넥터: [T3 Code](https://github.com/pingdotgg/t3code) 스레드 안에서 일하는 리드가 agent 노드를 T3 Code의 위임 스레드(`delegate_task`)로 넘긴다. T3 Code는 스레드·프로바이더·자식 스레드를 스스로 관리하는 메타 하네스라서, mshr는 그래프(무엇을 언제)만 정하고 띄우기·보여 주기·승인은 T3에 맡긴다. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh next --all --json                       # T3 Code 안이면 --client t3code를 알아서 고른다
msh next --all --provider codex --json      # 자식을 다른 프로바이더(provider 인스턴스 id)로
```

- 노드 하나 = 자식 스레드 하나 (오른쪽 패널 탭). 자식은 끝날 때 직접 `msh done`을 부르고, T3가 리드 스레드를 깨운다. 리드는 넘긴 뒤 `msh wait` 대신 턴을 끝낸다.
- `--provider <id>`로 위임할 인스턴스를 지정한다. 일반 디스패치는 `tool`, `server`, `arguments`를 반환한다. 워크플로 드라이버는 `next --all --client t3code --workflow`로 단계에 필요한 `selection`도 요청한다.
- 모델 등급: `fast`/`deep`은 그 프로바이더의 추론 강도 옵션(Claude `effort`, Codex `reasoningEffort`)을 low/high로. 프로바이더의 옵션을 모르면 작업의 `notices`에 알린다. 모델 이름은 그대로 `target.model`.
- 같은 배정을 두 번 넘겨도 자식은 하나다 (`clientRequestId`가 배정마다 같다).
- 한계: `delegate_task`는 T3 Code 안의 에이전트만 쓸 수 있다. 자식 권한은 부모를 넘지 못하고, 자식 셸에는 msh 환경 변수가 없다 (프롬프트에 `-C`/`-g`와 msh 실행 경로를 싣는다).
- T3 프로바이더 표(`PROVIDER_IDS`, `DEFAULT_MODELS`, `EFFORT_OPTIONS`)는 터미널 어댑터 [`@mshr/term-t3code`](../term-t3code)와 같이 쓴다.
- **실험 기능: 워크플로 드라이버.** `msh connect t3code --workflow`가 T3 워크플로 폴더(`T3CODE_WORKFLOWS` 또는 `~/.t3/workflows`)에 `mshr.ts`를 쓴다. 리드 없이 T3 서버가 `msh wait` → `msh next --all` → 노드마다 agent 스레드 → 못 끝낸 노드는 배정 토큰으로 대신 기록을 되풀이한다. 그래프 상태는 그대로 `.mshr/`에 있다. T3 Labs → Workflows를 켜야 하고, 시작은 `t3 workflow start mshr --input '{"root":"/abs/project"}'`. 입력: `provider`(기본 `claudeAgent`), `model`(기본 모델을 모르는 provider 인스턴스면 필수), `limit`(양의 정수). 한계: 한 회차에 쥔 노드가 다 끝나야 다음 회차. 실패한 노드나 스레드가 끝났는데 쥐인 채 남은 노드는 T3 "Needs you" 질문으로 올라간다.
- 리드 사용법: `msh skill clients`.

라이선스 MIT.
