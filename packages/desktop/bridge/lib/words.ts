/**
 * 앱이 쓰는 말. 지도 화면(packages/ui/app)의 글은 packages/ui/words에, 앱에만 있는 글은 words/에 말마다 한 파일씩 있고 Rust 쪽(src/lib/words.rs)도 같은 것을 읽는다.
 * 어느 말로 보일지는 Rust 쪽이 정해 알려 준다.
 * 글은 쓰는 자리에서 say("영어 글")로 감싼다. 에이전트에게만 하는 말(entities/lead/prompts.ts의 지시문)은 옮기지 않는다.
 */
import { BOOKS as MAP } from "../../../ui/app/languages.js";
import { locale, say, speak } from "../../../ui/app/words.js";
import de from "../../words/de.json";
import es from "../../words/es.json";
import fr from "../../words/fr.json";
import ja from "../../words/ja.json";
import ko from "../../words/ko.json";
import ptBR from "../../words/pt-BR.json";
import zhHans from "../../words/zh-Hans.json";
import zhHant from "../../words/zh-Hant.json";

export { locale, say };
type Book = Record<"app" | "core", Record<string, string>>;
/** 열쇠는 언어의 이름이자 words/의 파일 이름이고, 날짜를 적을 때도 쓴다. */
export const BOOKS = { ko, ja, "zh-Hans": zhHans, "zh-Hant": zhHant, es, fr, de, "pt-BR": ptBR } satisfies Record<keyof typeof MAP, Book>;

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

/** 번역이 없는 말이면 영어로 말한다. */
export function speakIn(language = "en"): void {
  const known = language in BOOKS ? (language as keyof typeof BOOKS) : undefined;
  speak(known ? { ...MAP[known], ...BOOKS[known].app } : {}, known ?? "en");
  heard = Object.entries<string>(known ? BOOKS[known].core : {}).map(patternOf);
}

/** core는 터미널에서도 쓰여 영어로만 말한다. 아는 글이면 지금 고른 말로 바꾸고, 모르는 글은 그대로 둔다. */
export function fromCore(text: string): string {
  for (const [pattern, names, to] of heard) {
    const found = pattern.exec(text);
    if (found) return to.replace(/\{(\w+)\}/g, (_, name: string) => found[names.indexOf(name) + 1]!);
  }
  return text;
}
