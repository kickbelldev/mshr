# mshr 실행 이벤트 로그 (dogfood 실행, 2026-11-26 ~ 11-30)

시각화용 원본. 각 폴더는 로컬 Mac(`<저장소>-<그래프>`) 또는 클라우드 실행(`cloud-*`)이며, `.mshr/` 상태 디렉터리의 `events.jsonl`(그리고 있으면 `members.json`, `mshr.yaml`)을 그대로 복사했다.

| 폴더 | 원본 | 이벤트 | 노드 | 기간 (UTC) |
|---|---|---|---|---|
| mshr-default | `~/dev/mshr/.mshr/events.jsonl` (기본 그래프, mshr.yaml과 이름 붙은 그래프 도입 전의 cmux 그래프; [dogfood-cmux.md](../dogfood-cmux.md)) | 10 | 11 | 11-26 12:30 → 12:32 |
| mshr-cmux-adapter | `~/dev/mshr/.mshr/graphs/cmux-adapter/events.jsonl` ([dogfood-cmux.md](../dogfood-cmux.md)) | 74 | 11 | 11-26 12:32 → 23:39 |
| mshr-cmux-trial-default | `~/dev/mshr-cmux-trial/.mshr/` (`events.jsonl`, `members.json`은 `{}`: 멤버 정리 후; [dogfood-cmux.md](../dogfood-cmux.md)) | 12 | 4 | 11-26 23:32 → 23:38 |
| mshr-adapters-adapters | `~/dev/mshr-adapters/.mshr/graphs/adapters/events.jsonl` ([dogfood-adapters.md](../dogfood-adapters.md)) | 226 | 21 | 11-26 23:40 → 11-27 00:01 |
| cloud-research | 클라우드 리서치 보고서 v1 (`events.jsonl`, `mshr.yaml`; [dogfood-general.md](../dogfood-general.md)) | 51 | 10 | 11-27 01:08 → 01:17 |
| cloud-content | 클라우드 한 자료로 글 4종 (`events.jsonl`, `mshr.yaml`; [dogfood-general.md](../dogfood-general.md)) | 39 | 11 | 11-27 01:09 → 01:12 |
| cloud-research2 | 클라우드 리서치 보고서 v2 (`each`·`fixes`, `events.jsonl`, `mshr.yaml`; [dogfood-general.md](../dogfood-general.md)) | 33 | 13 | 11-30 00:02 → 00:05 |

비밀 정보 확인: 자격 증명·API 키·이메일은 없다. `claim` 이벤트의 `token`은 msh가 노드를 잡을 때 쓰는 로컬 UUID라 그대로 두었다. 홈 폴더 경로는 `~`로 바꿨고, 임시 폴더 경로는 들어 있다.
