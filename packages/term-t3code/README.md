# @mshr/term-t3code

[mshr](https://github.com/kickbelldev/mshr) 멤버를 [T3 Code](https://github.com/pingdotgg/t3code) 스레드로 띄우는 어댑터 (실험적). 멤버 하나가 스레드 하나다. `@mshr/cli`에 함께 들어 있어 따로 설치할 필요는 없다.

```sh
msh members up --team app --role dev --term t3code
```

- 로컬 T3 Code 서버(데스크톱 앱 또는 `t3 serve`)가 실행 중이어야 한다.
- 환경 변수: `MSHR_T3_BIN`(바이너리 경로, 기본 `t3`), `MSHR_T3_PROVIDER`, `MSHR_T3_MODEL`, `MSHR_T3_BASE_DIR`.
- 한계: t3 CLI에 스레드를 닫는 명령이 없어 `msh members down`이 스레드를 닫지 못한다. 서버가 띄운 에이전트에는 msh의 환경 변수가 전달되지 않는다.

라이선스 MIT.
