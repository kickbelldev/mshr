# 배포

npm `@mshr` 스코프에 `packages/*`의 패키지 12개를 같은 버전으로 낸다: `@mshr/core`, `@mshr/project`, `@mshr/ui`, `@mshr/cli`, `@mshr/claude-code`, `@mshr/codex`, `@mshr/antigravity`, `@mshr/t3code`, `@mshr/term-cmux`, `@mshr/term-herdr`, `@mshr/term-orca`, `@mshr/term-t3code`. `@mshr/desktop`과 `@mshr/settings`는 `private`이라 npm에 내지 않고 버전도 올리지 않는다.

`npm publish`가 아니라 **`pnpm publish`** 로 낸다. 패키지끼리의 `workspace:*` 의존은 pnpm이 배포할 때 실제 버전(`0.1.0` 등)으로 바꿔 준다. `npm publish`로 내면 `workspace:*`가 그대로 올라가 설치가 깨진다.

## 처음 한 번

1. npmjs.com에서 `mshr` 조직(organization)을 만든다 (공개 패키지는 무료). 스코프 `@mshr`가 이 조직이다.
2. `npm login` (2단계 인증을 켜 두었으면 배포 때 OTP를 묻는다).

## 매번

1. 버전 올리기: `packages/*/package.json`의 `version`을 모두 같은 값으로 (예: `0.1.0` → `0.1.1`). 플러그인 쪽(`plugin/lib/msh.mjs`, `plugin/skills/`, `plugin/agents/`, `plugin/.claude-plugin/plugin.json`, `plugin/.codex-plugin/plugin.json`의 `version`)은 손대지 않는다: 다음 단계의 번들이 `@mshr/cli` 버전으로 다시 만든다. 번들된 `msh --version`도 그 버전을 쓴다.
2. 확인: **Mac에서** `pnpm release:check`와 `pnpm typecheck`, 그리고 `packages/desktop`에서 `cargo test`. CI는 Ubuntu에서만 돌므로 macOS 문제는 여기서만 드러난다. `release:check`는 빌드 → 플러그인 번들(`pnpm bundle`) → 테스트(`pnpm verify`) 순서로 돈 뒤, 패키지마다 올라갈 파일 목록을 보여 준다 (실제로 올리지는 않는다). `pnpm typecheck`는 `packages/ui/app/`을 포함한 전체 타입 검사를 실행한다. 테스트가 번들 뒤에 도는 이유: 테스트는 번들과 매니페스트가 CLI 버전과 같은지 확인하므로, 버전을 올린 직후에는 번들을 새로 만들어야 통과한다. 번들과 매니페스트 변경분도 함께 커밋한다.
3. 커밋하고 main에 반영한 뒤 `git tag v0.1.1 && git push origin v0.1.1`. 그 커밋의 CI(Ubuntu)가 통과한 것을 보고 다음 단계로 간다. 러너를 받지 못해 취소됐으면 그 job만 다시 돌린다. 테스트가 실패했으면 고쳐서 main에 넣고 태그를 그 커밋으로 옮긴다 (아직 npm에 내기 전이라 같은 버전을 써도 된다).
4. 배포: `pnpm release` (pnpm은 의존 순서대로 core부터 낸다. 이미 그 버전이 있는 패키지는 건너뛴다).
5. 확인: `npm install -g @mshr/cli && msh --version && msh skill | head -3`.

## 패키지에 들어가는 것

- 모든 패키지: `dist/`, `README.md`, `LICENSE`, `package.json`.
- `@mshr/cli` 빌드 시 `scripts/copy-skill.mjs`가 저장소의 `skills/`를 패키지의 `skill/`로 복사한다. `msh skill`은 실행 지침을, `msh skill inspect`는 점검 지침을 출력한다. `msh skill clients`와 `msh skill teams`로 위임과 팀 운영 부록을 읽을 수 있다.

## 데스크톱 앱

npm이 아니라 GitHub Release에 설치 파일(`mshr-<버전>-arm64.dmg`)로 낸다. macOS 13.5 이상, Apple 실리콘용 하나다. 버전은 `@mshr/cli`와 같고, 앱 안의 msh도 그 버전이다. 앱이 스스로 업데이트하지는 않는다. Node.js는 앱에 들어 있고, 쓰는 사람의 컴퓨터에는 일을 맡길 `claude`나 `codex`만 있으면 된다.

### 처음 한 번

1. Rust(stable)와 `cargo install --locked cargo-about --features cli`.
2. 서명: [Apple Developer Program](https://developer.apple.com/programs/)에 가입하고 "Developer ID Application" 인증서를 만들어 키체인에 넣는다. `security find-identity -v -p codesigning`에 보이는 이름을 쓴다.
3. 공증: 앱 암호를 만들어 `xcrun notarytool store-credentials mshr --apple-id <Apple ID> --team-id <팀>`으로 저장한다. 비밀 값은 키체인에만 남고 저장소에는 적지 않는다.

### 매번

1. Node.js 24의 [새 보안 판](https://nodejs.org/en/blog/vulnerability)이 나왔으면 [packages/desktop/node-runtime.mjs](../packages/desktop/node-runtime.mjs)의 버전과 체크섬을 올려 먼저 main에 넣는다. 앱에 든 Node는 사용자가 따로 올릴 수 없다.
2. 위의 npm 배포에서 태그를 만든 커밋에서, 고친 것이 없는 상태로 만든다.

   ```sh
   MSHR_SIGN_IDENTITY="Developer ID Application: <이름> (<팀>)" MSHR_NOTARY_PROFILE=mshr pnpm --filter @mshr/desktop dmg
   ```

3. 확인: 만든 dmg를 브라우저로 내려받은 것처럼 다른 Mac이나 다른 계정에서 연다. 앱을 Applications로 옮기고 띄워 일을 하나 맡겨 보고, Help > Third-Party Notices가 열리는지 본다.
4. 그 태그의 GitHub Release에 dmg를 붙인다.

앱에 든 Node.js는 Node.js Foundation이 서명한 그대로다. 그 서명에는 Apple이 공증에서 보통 거절하는 권한(`get-task-allow`)이 있다. 우리 앱에 넣은 채로 통과하는지는 아직 제출해 보지 않았다. 거절되면 `node`를 우리 인증서로 다시 서명하되, `codesign -d --entitlements -`로 본 권한에서 그것만 뺀다.

두 환경 변수가 없으면 공증하지 않은 dmg가 나온다. 받은 사람이 한 번 열어 막힌 뒤 시스템 설정 > 개인정보 보호 및 보안에서 "그래도 열기"를 눌러야 하므로, 시험해 볼 사람에게만 건넨다. Homebrew의 공식 cask도 Gatekeeper 검사를 통과하지 못하는 앱을 받지 않는다.

앱은 dmg에서 바로 띄우지 말고 Applications로 옮겨 쓰라고 안내한다. 에이전트가 부르는 `msh`가 앱 안에 있어서, dmg를 빼면 돌던 일이 msh를 찾지 못한다.

앱에는 `LICENSE.txt`, `THIRD-PARTY-NOTICES.txt`, `RUST-STANDARD-LIBRARY.html`, `NODE-LICENSE.txt`가 들어간다. 고지는 묶을 때 저절로 만들어진다 ([packages/desktop/notices.mjs](../packages/desktop/notices.mjs)).
