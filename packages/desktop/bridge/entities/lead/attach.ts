/** 할 말에 붙인 파일. */
import { constants, copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join, parse, sep } from "node:path";
import { workDir } from "@mshr/project";
import { say } from "../../lib/words.js";

const filesOf = (id: string) => join(workDir(id), "files");
/**
 * 붙인 파일을 작업의 폴더에 두고, 할 말 뒤에 그 자리를 적는다. 원래 것이 바뀌거나 사라져도 다시 읽을 수 있고,
 * 에이전트에게 이미 열어 준 폴더라 따로 허락할 것이 없다.
 */
export function attach(id: string, text: string, files: string[] = []): string {
  if (!files.length) return text;
  mkdirSync(filesOf(id), { recursive: true, mode: 0o700 });
  const kept = files.map((file) => {
    const { name, ext } = parse(file);
    let to: string;
    for (let n = 1; existsSync(to = join(filesOf(id), `${name}${n > 1 ? `-${n}` : ""}${ext}`)); n++);
    copyFileSync(file, to, constants.COPYFILE_FICLONE);
    return to;
  });
  return `${text.trim()}\n\n${say("Attached files:")}\n${kept.map((file) => `- ${file}`).join("\n")}`.trim();
}

/** 붙인 파일은 이름만 보인다. */
export const namesOnly = (id: string, text: string) => text.replaceAll(filesOf(id) + sep, "");
