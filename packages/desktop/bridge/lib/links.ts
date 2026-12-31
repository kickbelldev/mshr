/** 글에 적힌, 이 컴퓨터의 파일로 가는 주소. 에이전트마다 상대 경로, 절대 경로, file: 주소로 적고, 코드면 뒤에 줄 번호를 붙인다. */
import { homedir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";

/** dir: 상대 경로를 읽을 폴더. */
function read(href: string, dir: string): URL | undefined {
  const from = /^(?:file:|\/)/i.test(href) ? href : href.startsWith("~/") ? pathToFileURL(homedir()).href + href.slice(1) : `./${href}`;
  const base = pathToFileURL(`${dir}/`);
  return URL.canParse(from, base) ? new URL(from, base) : undefined;
}

/** 어디서 읽어도 같은 곳을 가리키는 주소. */
export const fixed = (href: string, dir: string): string => read(href, dir)?.href ?? href;

/** 가리킬 만한 절대 경로들. 적힌 그대로가 먼저이고, 그다음이 줄 번호를 뺀 것이다. */
export function pathsOf(href: string, dir: string): string[] {
  // 이름에 #, ?, %가 든 파일도 있다.
  const ways = [href.replace(/[#?]/g, encodeURIComponent), href, href.replace(/[#?%]/g, encodeURIComponent)];
  const paths = ways.flatMap((way) => {
    try {
      const url = read(way, dir);
      return url ? [fileURLToPath(url)] : [];
    } catch {
      return [];
    }
  });
  return [...new Set([...paths, ...paths.map((path) => path.replace(/(?::\d+){1,2}(?:-\d+)?$/, ""))])];
}

/** 한글 이름은 저장한 프로그램에 따라 풀어 적히기도 한다. */
export const samePath = (a: string, b: string): boolean => a.normalize("NFC") === b.normalize("NFC");
