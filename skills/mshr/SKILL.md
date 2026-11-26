---
name: mshr
description: Plan and run multi-step work (installs, builds, tests, checks, plus steps that need judgment) as a task graph with the msh CLI, so independent steps run in parallel and unchanged steps are skipped.
---

# mshr: 작업 그래프로 일하기

> 초안. 지금 동작하는 명령: init, plan, run, wait, next, done, fail, status, show. 수정 연산(add, rm, dep, patch)은 아직 없다.

## 언제 쓰나

- 서로 독립적인 셸 작업(빌드, 테스트, 린트, 생성 스크립트)이 여러 개일 때
- 같은 검사를 수정할 때마다 반복해서 돌릴 때 (바뀐 부분만 다시 돈다)
- 결정적 작업과 판단이 필요한 작업이 섞여 있을 때

명령 한두 개로 끝나는 일에는 쓰지 않는다.

## 그래프 만들기

`mshr.yaml`에 노드를 적는다. 판단이 필요 없는 작업은 `run`, 판단이 필요한 작업은 `agent`.

```yaml
version: 1
nodes:
  install: { run: pnpm install, inputs: [package.json, pnpm-lock.yaml] }
  test:    { run: pnpm test, needs: [install], inputs: ["src/**"] }
  lint:    { run: pnpm lint, needs: [install] }
  review:  { agent: 실패 원인을 정리해라, needs: [test, lint] }
```

- 가능한 많은 일을 `run` 노드로 만든다. 런타임이 직접 병렬 실행하고 토큰을 쓰지 않는다.
- `needs`에는 진짜 의존만 적는다. 불필요한 의존은 병렬성을 깎는다.
- `inputs`를 적으면 파일이 안 바뀐 노드는 캐시로 건너뛴다.

## 실행 루프

```sh
msh plan mshr.yaml
msh run
msh wait --timeout 60      # 에이전트가 나설 일이 생기면 반환
```

`msh wait`가 반환한 이유에 따라:

- **agent 노드 준비**: `msh next`로 작업을 받아 수행하고 `msh done <id> --summary "..."`. 서브에이전트에 맡겨도 된다. 그동안 run 노드는 계속 돈다.
- **노드 실패**: `msh show <id> --log`로 원인을 보고, 고친 뒤 `msh patch`로 그래프를 수정하거나 재실행한다.
- **타임아웃**: 다시 `msh wait`.
- **전체 완료**: `msh status`로 요약을 보고 사용자에게 보고한다.

## 재계획

수정 연산(`msh add`, `msh dep`, `msh patch`)은 아직 구현 전이다. 지금은 `mshr.yaml`을 고친 뒤 다시 적재한다.

```sh
msh plan mshr.yaml && msh run
```

`msh run`은 그래프 전체를 다시 평가하지만, 노드 정의와 입력 파일과 상위 출력이 같은 노드는 캐시로 건너뛴다. 코드를 고치고 다시 돌리면 바뀐 부분만 실행된다. 상위 노드를 다시 돌려도 출력이 같으면 하위 노드는 건너뛴다.

## 출력 다루기

`msh status`와 `msh wait`는 요약만 준다. 원문 로그는 꼭 필요할 때만 `msh show <id> --log`로 본다. 기계적으로 처리할 땐 `--json`.
