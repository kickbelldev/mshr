# @mshr/t3code

[mshr](https://github.com/kickbelldev/mshr) 클라이언트 커넥터: [T3 Code](https://github.com/pingdotgg/t3code) 스레드 안에서 일하는 리드가 agent 노드를 T3 Code의 위임 스레드(`delegate_task`)로 넘긴다. T3 Code는 스레드·프로바이더·자식 스레드를 스스로 관리하는 메타 하네스라서, mshr는 그래프(무엇을 언제)만 정하고 띄우기·보여 주기·승인은 T3에 맡긴다. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh next --all --json                       # T3 Code 안이면 --client t3code를 알아서 고른다
msh next --all --subagent codex --json      # 자식을 다른 프로바이더(provider 인스턴스 id)로
```

- 노드 하나 = 자식 스레드 하나 (오른쪽 패널 탭). 자식은 끝날 때 직접 `msh done`을 부르고, T3가 리드 스레드를 깨운다. 리드는 넘긴 뒤 `msh wait` 대신 턴을 끝낸다.
- 모델 등급: `fast`/`deep`은 그 프로바이더의 추론 강도 옵션(Claude `effort`, Codex `reasoningEffort`)을 low/high로. 모델 이름은 그대로 `target.model`.
- 같은 배정을 두 번 넘겨도 자식은 하나다 (`clientRequestId`가 배정마다 같다).
- 한계: `delegate_task`는 T3 Code 안의 에이전트만 쓸 수 있다. 자식 권한은 부모를 넘지 못하고, 자식 셸에는 msh 환경 변수가 없다 (프롬프트에 `-C`/`-g`와 msh 실행 경로를 싣는다).
- T3 프로바이더 표(`PROVIDER_IDS`, `DEFAULT_MODELS`, `EFFORT_OPTIONS`)는 터미널 어댑터 [`@mshr/term-t3code`](../term-t3code)와 같이 쓴다.
- 리드 사용법: `msh skill clients`.

라이선스 MIT.
