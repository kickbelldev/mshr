# 예시

[English](README.md) · 한국어

프로젝트에 복사해 쓰거나, 있는 자리에서 `msh plan <파일>`로 검사해 본다.

| 예시 | 보여 주는 것 | 준비물 |
| --- | --- | --- |
| [quickstart-ko/](quickstart-ko), 영어판 [quickstart/](quickstart) | 처음 해 보는 예시. 에이전트 수정 → 동시에 도는 검사 → 사용자 승인, 실패하면 다시 맡기기 | Node.js |
| [basic-ko.yaml](basic-ko.yaml), 영어판 [basic.yaml](basic.yaml) | 설치 → 테스트와 타입 검사 동시에 → 실패 원인 정리. 자기 프로젝트에 맞게 명령을 바꿔 쓴다 | `test`, `typecheck` 스크립트가 있는 pnpm 프로젝트 |
| [review-files-ko.yaml](review-files-ko.yaml), 영어판 [review-files.yaml](review-files.yaml) | 실행 중에 펼치기. `src/`의 파일을 찾아 파일마다 리뷰를 하나씩 만들고 끝에 모은다 | Node.js, `src/` 폴더의 `.js`·`.mjs`·`.ts` 파일 |

quickstart를 따라 하는 방법은 [README의 처음 해 보기](../README.ko.md#처음-해-보기)에 있다.
