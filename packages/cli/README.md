# @mshr/cli

`msh`: AI 에이전트(Claude Code, Codex, Cursor 등)가 쓰는 작업 그래프 런타임 [mshr](https://github.com/kickbelldev/mshr)의 명령.

셸, 테스트, 빌드 같은 결정적 단계는 msh가 그래프를 따라 병렬로 직접 실행하고, 판단이 필요한 단계만 에이전트에게 넘긴다. 바뀌지 않은 단계는 콘텐츠 해시 캐시로 건너뛰고, 에이전트는 전체 로그 대신 짧은 요약만 읽는다.

## 설치

Node.js 24 이상.

```sh
npm install -g @mshr/cli
msh --version
```

## 에이전트에게 사용법 알려주기

- **Claude Code**: `/plugin marketplace add kickbelldev/mshr` 후 `/plugin install mshr@mshr`. 또는 `mkdir -p .claude/skills && cp -R "$(dirname "$(msh skill --path)")" "$(dirname "$(msh skill inspect --path)")" .claude/skills/`.
- **Codex, ChatGPT 데스크톱**: `codex plugin marketplace add kickbelldev/mshr` 후 `codex plugin add mshr@mshr` ([플러그인 안내](https://github.com/kickbelldev/mshr/blob/main/docs/plugins.md)).
- **Codex, Cursor 등**: `msh skill >> AGENTS.md`처럼 규칙 파일에 넣거나 `msh skill --path`가 알려 주는 파일을 참조하게 한다.

새 그래프의 계획과 위임은 `msh skill`, 인계·진단과 재실행 범위 확인은 `msh skill inspect`에서 안내한다.

## 써 보기

```yaml
# mshr.yaml (package-lock.json과 lint, test 스크립트가 있는 npm 프로젝트)
version: 1
nodes:
  install: { run: npm ci, inputs: [package.json, package-lock.json] }
  lint:    { run: npm run lint, needs: [install], inputs: ["src/**"], optional: true }
  test:    { run: npm test, needs: [install], inputs: ["src/**", "test/**"], optional: true }
  review:  { agent: "Read the test and lint summaries and list the root causes of any failures.", needs: [test, lint] }
```

```sh
msh plan            # 검증하고 불러오기
msh run             # 백그라운드에서 시작
msh wait            # 에이전트가 나설 일이 생기면 돌아온다
msh next            # agent 노드 받기
msh done review --claim <token> --summary "..."   # msh next가 출력한 명령
msh map --serve --open   # 계속 갱신되는 실행 지도. 에이전트의 질문과 승인 요청에 바로 답한다
```

설치하고 바로 돌려 볼 수 있는 [첫 예시](https://github.com/kickbelldev/mshr/tree/main/examples/quickstart)가 있다. 노드 필드와 그래프 필드 전체 설명은 [그래프 파일 문서](https://github.com/kickbelldev/mshr/blob/main/docs/graph-file.md), 명령은 `msh --help`.

라이선스 MIT.
