/**
 * 앱이 쓰는 말. 번역은 words/ko.json 하나에 있고 Rust 쪽(src/words.rs)도 같은 것을 읽는다. 어느 말로 보일지는 Rust 쪽이 정해 알려 준다.
 * 글은 쓰는 자리에서 say("영어 글")로 감싼다. 에이전트에게만 하는 말(requests.ts의 지시문)은 옮기지 않는다.
 */
import { say, speak } from "../../ui/app/words.js";
import ko from "../words/ko.json";

export { say };
export type Language = "en" | "ko";

let heard: [pattern: RegExp, names: string[], to: string][] = [];

/** core가 던진 영어 글을 알아보는 식. 값이 든 자리({name})는 무엇이든 맞는다. */
function patternOf([from, to]: [string, string]): (typeof heard)[number] {
  const names: string[] = [];
  const source = from.split(/(\{\w+\})/).map((part) => {
    if (!/^\{\w+\}$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    names.push(part.slice(1, -1));
    return "(.+?)";
  });
  return [new RegExp(`^${source.join("")}$`, "s"), names, to];
}

export function speakIn(language: Language): void {
  speak(language === "ko" ? ko.app : {}, language);
  heard = language === "ko" ? Object.entries(ko.core).map(patternOf) : [];
}

/** core는 터미널에서도 쓰여 영어로만 말한다. 아는 글이면 지금 고른 말로 바꾸고, 모르는 글은 그대로 둔다. */
export function fromCore(text: string): string {
  for (const [pattern, names, to] of heard) {
    const found = pattern.exec(text);
    if (found) return to.replace(/\{(\w+)\}/g, (_, name: string) => found[names.indexOf(name) + 1]!);
  }
  return text;
}
