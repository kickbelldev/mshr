# mshr 문서

[English](README.md) · 한국어

## 핵심 문서

| 문서 | 내용 |
| --- | --- |
| [../README.ko.md](../README.ko.md), 영어판 [../README.md](../README.md) | mshr 소개, 설치, 처음 해 보기, 자주 쓰는 명령 |
| [graph-file.ko.md](graph-file.ko.md), 영어판 [graph-file.md](graph-file.md) | `mshr.yaml`의 노드·그래프 필드 전체, 엄격한 검사와 CI 종료 코드 |
| [../examples/README.ko.md](../examples/README.ko.md), 영어판 [../examples/README.md](../examples/README.md) | 바로 돌려 볼 수 있는 예시 |
| [design.md](design.md) | 아키텍처, 배정 상태 기계, 불변식, 엔티티 소유권, CLI, 캐시, 상태 저장 |
| [how-it-works.md](how-it-works.md) | 외부 사용자를 위한 design.md의 영어 요약 |
| [plugins.ko.md](plugins.ko.md), 영어판 [plugins.md](plugins.md) | Claude Code·Codex/ChatGPT 플러그인, MCP 서버, 실행 지도 화면, 번들 갱신 |
| [releasing.md](releasing.md) | `@mshr/*` 패키지 버전 올리기, 검증, npm 배포 절차 |
| [brand.md](brand.md) | 이름 표기, 태그라인, 로고 파일, 색, 글꼴 |
| [../AGENTS.md](../AGENTS.md) | 저장소 작업 규칙, 모듈 경계, 빌드·검증 규칙 |

## 에이전트 스킬

- [../skills/run-task-graph/SKILL.md](../skills/run-task-graph/SKILL.md): 에이전트가 mshr 그래프를 짜고 실행하는 기본 지침 (`msh skill`)
- [기존 그래프 점검](../skills/inspect-task-graph/SKILL.md): 인계받은 그래프의 상태, 진행이 막힌 원인, 재실행·편집의 영향 확인 (`msh skill inspect`)
- [../skills/run-task-graph/references/clients.md](../skills/run-task-graph/references/clients.md): Claude Code·Codex 서브에이전트 연동 지침 (`msh skill clients`)
- [../skills/run-task-graph/references/teams.md](../skills/run-task-graph/references/teams.md): 팀·역할·대화형 멤버 세션 운영 지침 (`msh skill teams`)

## 실사용 기록과 실행 로그 (과거 dogfood)

- [dogfood-cmux.md](dogfood-cmux.md): cmux 어댑터를 mshr로 구현하며 남긴 마찰·실험 기록 (`graphs/cmux-adapter.yaml`)
- [dogfood-adapters.md](dogfood-adapters.md): herdr·orca·t3code 어댑터 병렬 작업 기록 (`graphs/adapters.yaml`)
- [dogfood-general.md](dogfood-general.md): 개발 외 작업(웹 조사, 글 4종 생성) 적용 기록
- [dogfood-splitting.md](dogfood-splitting.md): 작업 분할 지침, 계획 힌트, 실행 중 펼치기(`each.from`) 비교 실험 기록
- [dogfood-efficiency.md](dogfood-efficiency.md): 그냥 맡긴 것과 mshr로 맡긴 것의 시간·비용·정확도를 견준 결과 (재는 도구는 [bench/](../bench/README.md))
- [cmux-handoff.md](cmux-handoff.md): cmux 환경 인계 당시의 작업 메모
- [runs/README.md](runs/README.md): dogfood 실행에서 수집한 이벤트 로그(`events.jsonl`) 목록

## 어댑터 CLI 실측 자료

터미널 어댑터 구현과 테스트가 기준으로 삼는 각 도구의 도움말·JSON 응답·소스 캡처:

- `cmux-probe/`: cmux CLI 도움말·출력 캡처
- `herdr-probe/`: herdr(`hc`) CLI 도움말·실측 JSON 캡처
- `orca-probe/`: Orca CLI 도움말·문서 캡처
- `t3code-probe/`: T3 Code(`t3`) CLI 도움말·상태 단어 캡처
