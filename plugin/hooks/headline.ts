// 생성 파일: scripts/bundle.mjs가 packages/core/src/headline.ts를 복사한다. 고치지 말 것.
/**
 * 요약에서 한 줄로 보일 핵심. 노드 종류만 보고 한 곳에서 정한다: msh status와 Claude 패널이 모두 이것을 쓴다.
 * 명령은 결과를 끝에 찍고(테스트 집계 등), 에이전트와 사용자는 핵심을 먼저 쓰고 세부를 뒤에 붙인다.
 *
 * 이 파일은 아무것도 import하지 않는다: 패널은 scripts/bundle.mjs가 복사한 plugin/hooks/headline.ts로 같은 코드를 쓴다
 * (고치려면 이 파일을).
 */
export function headlineOf(kind: "run" | "agent" | "approval", text: string | undefined): string | undefined {
  const lines = (text ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (kind === "run") return lines.filter((l) => !/^exit \d+$/.test(l)).at(-1);
  return lines.find((l) => !DECORATION.test(l)) ?? lines[0];
}

/** 내용이 없는 서식 줄: 제목(## Summary), 콜론으로 끝나는 굵은 이름표(**Summary:**), 가로줄, 코드 울타리. */
const DECORATION = /^(#{1,6}\s.*|\*\*[^*]+(:\*\*|\*\*:)|([-*_])\3{2,}|```.*)$/;
