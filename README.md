# mshr

AI 에이전트(Claude Code, Codex, Cursor 등)가 쓰는 작업 그래프 런타임. 명령어는 `msh`.

썰매꾼(musher)이 개 팀을 몰듯, 에이전트는 계획과 판단만 하고 실제 작업은 그래프를 따라 병렬로 달린다.

- 준비된 노드는 단계 대기 없이 바로 병렬 실행
- 셸, 테스트, 빌드 같은 결정적 작업은 런타임이 직접 실행하고, 판단이 필요한 노드만 에이전트에게 넘김
- 결과가 같으면 하위 노드 재실행 생략 (콘텐츠 해시 캐시)
- 재계획은 그래프 전체가 아니라 수정 연산(추가, 삭제, 연결 변경)으로
- 에이전트에게는 결과 요약만 반환

> 상태: MVP 개발 중. npm 배포 전이라 저장소에서 바로 씁니다. 설계는 [docs/design.md](docs/design.md).

## 설치 (npm 배포 전)

```sh
git clone https://github.com/kickbelldev/mshr && cd mshr
pnpm install && pnpm build
export PATH="$PWD/bin:$PATH"   # msh 명령
msh --version
```

에이전트에게 사용법 알려주기:

- **Claude Code**: `/plugin marketplace add kickbelldev/mshr` 후 `/plugin install mshr@mshr`. 또는 `skills/mshr/`를 프로젝트의 `.claude/skills/`에 복사.
- **Codex, Cursor 등**: [skills/mshr/SKILL.md](skills/mshr/SKILL.md) 내용을 `AGENTS.md`나 규칙 파일에 넣거나 참조.

## 써 보기

```sh
cd your-project
msh plan mshr.yaml   # 예: examples/basic.yaml, 이 저장소의 mshr.yaml
msh run
msh wait             # agent 노드 준비, 실패, 완료 시 반환
msh next             # agent 노드 받기
msh done review --summary "..."
msh run && msh wait  # 코드 수정 후 다시: 바뀐 노드만 실행
```

## 패키지

| 패키지 | 설명 |
|---|---|
| [`@mshr/core`](packages/core) | 그래프 모델, 검증, 스케줄러, 캐시 |
| [`@mshr/cli`](packages/cli) | `msh` 명령 |

에이전트용 사용법은 [skills/mshr/SKILL.md](skills/mshr/SKILL.md).

## 개발

```sh
pnpm install
pnpm build
pnpm test
```

## 라이선스

MIT
