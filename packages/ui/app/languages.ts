/**
 * 화면이 할 수 있는 말. 번역은 words/에 말마다 한 파일씩 있다. 데스크톱 앱도 같은 것에 자기 글을 더해 쓴다 (packages/desktop/bridge/lib/words.ts).
 * 말을 더하려면 words/에 파일을 두고 BOOKS에 적는다. 데스크톱 앱의 words/와 src/lib/words.rs에도 같은 말이 있어야 한다.
 */
import de from "../words/de.json";
import es from "../words/es.json";
import fr from "../words/fr.json";
import ja from "../words/ja.json";
import ko from "../words/ko.json";
import ptBR from "../words/pt-BR.json";
import zhHans from "../words/zh-Hans.json";
import zhHant from "../words/zh-Hant.json";
import { speak, type Words } from "./words.js";

/** 열쇠는 언어의 이름이자 words/의 파일 이름이고, 날짜를 적을 때도 쓴다. */
export const BOOKS = { ko, ja, "zh-Hans": zhHans, "zh-Hant": zhHant, es, fr, de, "pt-BR": ptBR } satisfies Record<string, Words>;
export type Language = keyof typeof BOOKS;

/** 앱이나 브라우저가 알려 준 이름("pt-PT", "zh-Hant-TW")에 가장 가까운 말. 모르는 말이면 undefined. 데스크톱 앱의 of_locale과 규칙이 같다. */
export function languageOf(tag: string): Language | "en" | undefined {
  const [name, ...rest] = tag.toLowerCase().split(/[-_.@]/);
  if (name === "en") return "en";
  // 중국어는 글자가 둘이다. 글자가 적혀 있지 않으면 지역으로 안다.
  if (name === "zh") return /^(hant|tw|hk|mo)$/.test(rest.find((part) => /^(han[st]|tw|hk|mo)$/.test(part)) ?? "") ? "zh-Hant" : "zh-Hans";
  return (Object.keys(BOOKS) as Language[]).find((language) => language.split("-")[0] === name);
}

/** 원하는 순서로 적힌 이름 가운데 처음 아는 말로 말한다. 없으면 영어. */
export function speakLike(tags: readonly string[]): void {
  const language = tags.map(languageOf).find((known) => known !== undefined) ?? "en";
  // 영어로 보일 때 날짜와 시각은 컴퓨터가 쓰는 대로 둔다.
  if (language === "en") speak({});
  else speak(BOOKS[language], language);
  document.documentElement.lang = language;
}
