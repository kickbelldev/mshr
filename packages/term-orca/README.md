# @mshr/term-orca

[mshr](https://github.com/kickbelldev/mshr) 멤버를 [Orca](https://orca.dev) 터미널에 띄우는 터미널 어댑터. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh members up --team app --role dev --term orca
```

- Orca 앱이 실행 중이어야 한다 (`orca status --json`).
- 환경 변수: `MSHR_ORCA_BIN`(바이너리 경로), `MSHR_ORCA_WORKTREE`(터미널을 열 Orca worktree selector).

라이선스 MIT.
