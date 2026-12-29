# 배포

npm `@mshr` 스코프에 `packages/*`의 패키지 11개를 같은 버전으로 낸다: `@mshr/core`, `@mshr/ui`, `@mshr/cli`, `@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code`, `@mshr/term-cmux`, `@mshr/term-herdr`, `@mshr/term-orca`, `@mshr/term-t3code`.

`npm publish`가 아니라 **`pnpm publish`** 로 낸다. 패키지끼리의 `workspace:*` 의존은 pnpm이 배포할 때 실제 버전(`0.1.0` 등)으로 바꿔 준다. `npm publish`로 내면 `workspace:*`가 그대로 올라가 설치가 깨진다.

## 처음 한 번

1. npmjs.com에서 `mshr` 조직(organization)을 만든다 (공개 패키지는 무료). 스코프 `@mshr`가 이 조직이다.
2. `npm login` (2단계 인증을 켜 두었으면 배포 때 OTP를 묻는다).

## 매번

1. 버전 올리기: `packages/*/package.json`의 `version`을 모두 같은 값으로 (예: `0.1.0` → `0.1.1`). 플러그인 쪽(`plugin/lib/msh.mjs`, `plugin/skills/`, `plugin/agents/`, `plugin/hooks/{headline,latest,phase}.ts`, `plugin/.claude-plugin/plugin.json`, `plugin/.codex-plugin/plugin.json`의 `version`)은 손대지 않는다: 다음 단계의 번들이 `@mshr/cli` 버전으로 다시 만든다. 번들된 `msh --version`도 그 버전을 쓴다.
2. 확인: `pnpm release:check`와 `pnpm typecheck`. `release:check`는 빌드 → 플러그인 번들(`pnpm bundle`) → 테스트(`pnpm verify`) 순서로 돈 뒤, 패키지마다 올라갈 파일 목록을 보여 준다 (실제로 올리지는 않는다). `pnpm typecheck`는 `packages/ui/app/`을 포함한 전체 타입 검사를 실행한다. 테스트가 번들 뒤에 도는 이유: 테스트는 번들과 매니페스트가 CLI 버전과 같은지 확인하므로, 버전을 올린 직후에는 번들을 새로 만들어야 통과한다. 번들과 매니페스트 변경분도 함께 커밋한다.
3. 커밋하고 main에 반영한 뒤 `git tag v0.1.1 && git push origin v0.1.1`. 이 태그가 CI를 Ubuntu와 macOS에서 돌린다. PR과 main의 CI는 Ubuntu만 돌리므로, 둘 다 통과한 것을 보고 다음 단계로 간다. 러너를 받지 못해 취소됐으면 그 job만 다시 돌린다. 테스트가 실패했으면 고쳐서 main에 넣고 태그를 그 커밋으로 옮긴다 (아직 npm에 내기 전이라 같은 버전을 써도 된다).
4. 배포: `pnpm release` (pnpm은 의존 순서대로 core부터 낸다. 이미 그 버전이 있는 패키지는 건너뛴다).
5. 확인: `npm install -g @mshr/cli && msh --version && msh skill | head -3`.

## 패키지에 들어가는 것

- 모든 패키지: `dist/`, `README.md`, `LICENSE`, `package.json`.
- `@mshr/cli` 빌드 시 `scripts/copy-skill.mjs`가 저장소의 `skills/`를 패키지의 `skill/`로 복사한다. `msh skill`은 실행 지침을, `msh skill inspect`는 점검 지침을 출력한다. `msh skill clients`와 `msh skill teams`로 위임과 팀 운영 부록을 읽을 수 있다.
