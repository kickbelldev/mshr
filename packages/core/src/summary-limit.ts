/** 한 줄짜리 빌드 출력도 상태, 지도, 프롬프트에 통째로 들어가지 않게 한다.
 * UTF-16 기준이며 양쪽 절단점에서 서로게이트 쌍을 나누지 않는다. 원문 로그와 해시에는 적용하지 않는다.
 */
export const SUMMARY_LIMIT = 4096;

export function limitSummary(text: string, limit = SUMMARY_LIMIT): string {
  if (text.length <= limit) return text;
  if (limit < 40) return limit > 0 ? "…" : "";
  const space = limit - 40;
  let head = Math.floor(space / 2);
  let tail = text.length - (space - head);
  const low = (i: number) => text.charCodeAt(i) >= 0xdc00 && text.charCodeAt(i) <= 0xdfff;
  if (low(head)) head--;
  if (low(tail)) tail++;
  return text.slice(0, head) + ` … [${tail - head} chars omitted] … ` + text.slice(tail);
}
