/**
 * 화면의 말. 열쇠는 영어 글 그대로라, 번역이 없는 글은 영어로 보인다.
 * 번역은 words/에 있고 어느 말로 보일지는 languages.ts가, 데스크톱 앱에서는 packages/desktop/bridge/lib/words.ts가 정한다. 빠진 번역은 words.test.ts가 알린다.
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
