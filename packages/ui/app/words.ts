/**
 * 화면의 말. 열쇠는 영어 글 그대로라, 번역을 받지 않은 화면(MCP 앱, 지도 HTML)과 아직 옮기지 않은 글은 영어로 보인다.
 * 데스크톱 앱만 번역(packages/desktop/words/ko.json)을 넣는다. 거기 없는 글을 say로 부르면 packages/desktop/bridge/words.test.ts가 알린다.
 */
export type Words = Record<string, string>;
export type Values = Record<string, string | number>;

let words: Words = {};
/** 날짜와 시각을 적는 말. 정하지 않았으면 컴퓨터의 것이다. */
export let locale: string | undefined;

export function speak(next: Words, as?: string): void {
  [words, locale] = [next, as];
}

/** 이 글을 지금 고른 말로. {이름} 자리에는 values의 값이 들어간다. */
export const say = (text: string, values: Values = {}): string =>
  (words[text] ?? text).replace(/\{(\w+)\}/g, (whole, name: string) => String(values[name] ?? whole));
