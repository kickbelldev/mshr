# @mshr/term-cmux

[mshr](https://github.com/kickbelldev/mshr) 멤버를 [cmux](https://cmux.com) split에 띄우는 터미널 어댑터 (macOS, 실험적). `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh members up --team app --role dev --term cmux
```

- msh와 리드 에이전트를 cmux 안의 터미널에서 실행한다. cmux는 기본 설정(`cmuxOnly`)에서 자기 안에서 시작된 프로세스의 제어만 받는다. 밖에서 연결해야 하면 cmux 소켓 모드를 `password`로 두고 `CMUX_SOCKET_PASSWORD`를 설정한다.
- 환경 변수: `MSHR_CMUX_BIN`(바이너리 경로), `MSHR_CMUX_WORKSPACE`(split을 만들 workspace), `MSHR_CMUX_DIRECTION`(`left|right|up|down`, 기본 `right`).

라이선스 MIT.
