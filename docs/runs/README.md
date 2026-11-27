# mshr 실행 이벤트 로그 (이 Mac의 dogfood 실행, 2026-11-26)

시각화용 원본. 각 폴더는 `<저장소>-<그래프>`이고, `.mshr/` 상태 디렉터리의 `events.jsonl`(그리고 있으면 `members.json`)을 그대로 복사했다.

| 폴더 | 원본 | 이벤트 | 노드 | 기간 (UTC) |
|---|---|---|---|---|
| mshr-default | `~/dev/mshr/.mshr/events.jsonl` (기본 그래프, mshr.yaml과 이름 붙은 그래프 도입 전의 cmux 그래프) | 10 | 11 | 11-26 12:30 → 12:32 |
| mshr-cmux-adapter | `~/dev/mshr/.mshr/graphs/cmux-adapter/events.jsonl` | 74 | 11 | 11-26 12:32 → 23:39 |
| mshr-cmux-trial-default | `~/dev/mshr-cmux-trial/.mshr/` (events.jsonl, members.json는 `{}`: 멤버 정리 후) | 12 | 4 | 11-26 23:32 → 23:38 |
| mshr-adapters-adapters | `~/dev/mshr-adapters/.mshr/graphs/adapters/events.jsonl` | 226 | 21 | 11-26 23:40 → 11-27 00:01 |

비밀 정보 확인: 자격 증명·API 키·이메일은 없다. `claim` 이벤트의 `token`은 msh가 노드를 잡을 때 쓰는 로컬 UUID라 그대로 두었다. 홈 폴더 경로는 `~`로 바꿨고, 임시 폴더 경로는 들어 있다.
