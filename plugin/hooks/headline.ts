// 생성 파일: scripts/bundle.mjs가 packages/core/src/headline.ts를 복사한다. 고치지 말 것.
/**
 * 요약에서 한 줄로 보일 핵심. 노드 종류만 보고 한 곳에서 정한다: msh status와 Claude 패널이 모두 이것을 쓴다.
 * 명령은 결과를 끝에 찍고(테스트 집계 등), 에이전트와 사용자는 핵심을 먼저 쓰고 세부를 뒤에 붙인다.
 * 실패한 명령(요약의 첫 줄이 0이 아닌 exit)은 끝이 스택이나 개수일 때가 많아 까닭을 적은 줄을 먼저 고른다.
 *
 * 이 파일은 아무것도 import하지 않는다: 패널은 scripts/bundle.mjs가 복사한 plugin/hooks/headline.ts로 같은 코드를 쓴다
 * (고치려면 이 파일을).
 */
export function headlineOf(kind: "run" | "agent" | "approval", text: string | undefined): string | undefined {
  const lines = (text ?? "").split("\n").map((l) => l.trim()).filter((l) => l !== "");
  if (kind === "run") {
    const said = lines.filter((l) => !/^exit \d+$/.test(l));
    const failed = /^exit [1-9]/.test(lines[0] ?? "");
    return (failed ? said[reasonIn(said)] : undefined) ?? said.filter((l) => !NO_FAILURES.test(l)).at(-1) ?? said.at(-1);
  }
  return lines.find((l) => !DECORATION.test(l)) ?? lines[0];
}

/** 실패한 까닭을 적은 줄. 집계(1 failed)나 이름뿐인 줄보다 먼저 고른다. */
const REASON = /(^|[\s:(])([\w.]*(Error|Exception)|error|panic|panicked|fatal)\b[^:]*:\s*\S/i;
/** 무엇이 실패했는지 이름만 적은 줄. */
const FAILED = /^\s*(FAIL|FAILED|not ok|✗|×|✖|✕)(\s|$)|\bFAILED\b/;
/** 실패가 없다는 집계. 통과한 테스트의 마지막 줄로는 헷갈린다 (node --test). */
const NO_FAILURES = /^[#ℹ]\s*fail 0$/;

/** 실패를 알리는 줄인가. */
export const tellsFailure = (line: string): boolean => REASON.test(line) || FAILED.test(line);
/** 실패한 명령이 찍은 줄 가운데 까닭을 적은 첫 줄의 자리. 까닭이 없으면 실패한 것의 이름이라도. 없으면 -1. */
export function reasonIn(lines: string[]): number {
  const reason = lines.findIndex((l) => REASON.test(l));
  return reason >= 0 ? reason : lines.findIndex((l) => FAILED.test(l));
}

/** 내용이 없는 서식 줄: 제목(## Summary), 콜론으로 끝나는 굵은 이름표(**Summary:**), 가로줄, 코드 울타리. */
const DECORATION = /^(#{1,6}\s.*|\*\*[^*]+(:\*\*|\*\*:)|([-*_])\3{2,}|```.*)$/;
