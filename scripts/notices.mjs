// 번들에 묶이는 npm 패키지의 라이선스 고지. 번들은 주석을 지우므로(legalComments: "none") 배포물에 이 글을 함께 싣는다.
// 무엇이 묶이는지는 목록을 적어 두지 않고 esbuild의 metafile에서 읽는다. 라이선스 글이 없는 패키지가 섞이면 멈춘다.
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const logos = "packages/ui/app/logos";

/**
 * metafile들에서 실제로 출력에 들어간 패키지마다 { name, version, license, text }. 이름순이고 겹치지 않는다.
 * 경로는 저장소 뿌리에서 읽으므로 build에 absWorkingDir로 저장소 뿌리를 준다.
 */
export function noticesOf(...metafiles) {
  const notices = new Map();
  const add = (dir, { name, version, license }) => notices.set(`${name} ${version}`, { name, version, license, text: licenseIn(resolve(root, dir), name) });
  for (const { outputs } of metafiles) {
    for (const [path, { bytesInOutput }] of Object.values(outputs).flatMap((output) => Object.entries(output.inputs))) {
      if (bytesInOutput === 0) continue;
      const dir = /^.*node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(path)?.[0];
      if (dir) add(dir, JSON.parse(readFileSync(resolve(root, dir, "package.json"), "utf8")));
      // 저장소에 복사해 둔 남의 그림. 라이선스 글도 그 폴더에 있다.
      else if (path.startsWith(`${logos}/`) && path.endsWith(".svg")) add(logos, { name: "LobeHub Icons", version: "", license: "MIT" });
    }
  }
  return [...notices.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/** 고지들을 글 하나로. */
export function noticesText(notices) {
  return notices.map(({ name, version, license, text }) => `${"=".repeat(80)}\n${[name, version].filter(Boolean).join(" ")} (${license})\n${"-".repeat(80)}\n${text}\n`).join("\n");
}

function licenseIn(dir, name) {
  const files = readdirSync(dir).filter((file) => /^(licen[sc]e|copying|notice)/i.test(file)).sort();
  if (!files.some((file) => !/^notice/i.test(file))) throw new Error(`${name} is bundled but has no license file in ${dir}`);
  return files.map((file) => readFileSync(resolve(dir, file), "utf8").trim()).join("\n\n");
}
