# @mshr/term-herdr

[mshr](https://github.com/kickbelldev/mshr) 멤버를 herdr(`hc` CLI) 백그라운드 터미널에 띄우는 터미널 어댑터. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh members up --team app --role dev --term herdr
```

- 환경 변수: `MSHR_HERDR_BIN`(바이너리 경로, 기본 `hc`).
- 어댑터는 자기가 만든 터미널만 다룬다.
- `status()`는 `hc get --json`이 알려 주는 상태(`working`, `idle`, `done`, `blocked`, `error`, `finished`)를 msh 세션 상태로 바로 전달한다.

라이선스 MIT.
