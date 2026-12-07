# @mshr/core

[mshr](https://github.com/kickbelldev/mshr) 작업 그래프 엔진: 그래프 모델, 검증, 수정 연산, 스케줄러, 캐시, 상태 저장. 대부분은 `msh` 명령([`@mshr/cli`](https://www.npmjs.com/package/@mshr/cli))으로 쓰고, 이 패키지는 직접 어댑터나 도구를 만들 때 쓴다.

- 그래프 모델·검증·패치: `validateGraph`, `preparePlan`, `applyPatch`, `patchGraph`, `planWarnings`, `evalCondition`, `nextReshape`
- 스케줄러·캐시·러너: `runWorker`, `workerMain`, `cacheKey`, `explainNode`, `resolveNodeRunner`, `buildPrompt`, `agentSummary`, `budgetUse`
- 배정·세션·worktree: `decide`, `transition`, `claimNext`, `completeAgent`, `failAgent`, `joinSession`, `startSessions`, `stopSessions`, `keptWorktrees`, `retryKeptWorktrees`
- 클라이언트 배정은 `claimForClient(store, connector, { ctx, limit })`에서 노드별 프롬프트와 디스패치를 함께 만들고, 도중에 실패하면 이번 호출에서 획득한 배정을 모두 반환한다. `parseSubagent`와 `pickSubagent`가 단일 이름과 등급별 이름의 선택 규칙을 공유한다.
- 대기·실행 지도 데이터: `pollWait`, `buildMapData`, `paceOf`, `Store`, `deriveState`
- 확장 인터페이스와 서브패스: `TerminalAdapter`, `ClientConnector`, `@mshr/core/latest`(`Latest`)

설계는 [docs/design.md](https://github.com/kickbelldev/mshr/blob/main/docs/design.md).

라이선스 MIT.
