// 지도 화면(app/)을 한 덩어리 JS와 CSS로 묶어 src/app.generated.ts에 문자열로 넣는다.
// src/page.ts가 이것을 HTML에 인라인으로 싣는다 (외부 파일·네트워크 없이 열리게).
// 이 패키지의 build와 typecheck가 먼저 부른다. 생성 파일은 커밋하지 않는다.
// 묶인 패키지와 로고의 라이선스 고지는 JS 맨 앞의 주석으로 넣는다: msh map이 만든 HTML처럼 화면만 따로 나가는 곳에도 따라가게.
// npm 패키지에서 바로 읽을 수 있게 dist/THIRD-PARTY-NOTICES.txt로도 쓴다.
import { build } from "esbuild";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { noticesOf, noticesText } from "../../scripts/notices.mjs";

const root = new URL("./", import.meta.url);

/** 화면을 묶는다. 파일은 쓰지 않는다. metafile은 화면을 문자열로 싣는 scripts/bundle.mjs가 자기 고지를 만들 때도 쓴다. */
export async function bundleApp() {
  const { outputFiles, metafile } = await build({
    absWorkingDir: fileURLToPath(new URL("../../", root)),
    entryPoints: [fileURLToPath(new URL("app/index.ts", root))],
    bundle: true,
    loader: { ".svg": "dataurl" },
    write: false,
    metafile: true,
    format: "iife",
    globalName: "mshrMap",
    platform: "browser",
    target: "es2020",
    jsx: "automatic",
    jsxImportSource: "preact",
    minify: true,
    // 번역의 글자를 \u로 풀어 쓰면 두 배로 커진다. 페이지는 늘 UTF-8이다 (src/page.ts).
    charset: "utf8",
    legalComments: "none",
    logLevel: "warning",
  });
  const notices = noticesText(noticesOf(metafile));
  if (notices.includes("*/")) throw new Error("a license text would end the notice comment early");
  return { js: `/*!\n${notices}*/\n${outputFiles[0].text}`, notices, metafile };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { js, notices } = await bundleApp();
  const css = ["styles.css", "graph.css", "views.css"]
    .map((file) => readFileSync(new URL(`app/${file}`, root), "utf8"))
    .join("\n");
  writeFileSync(
    new URL("src/app.generated.ts", root),
    `// 생성 파일: packages/ui/build-app.mjs가 app/에서 만든다. 고치지 말 것.\nexport const MAP_UI_JS = ${JSON.stringify(js)};\nexport const MAP_UI_CSS = ${JSON.stringify(css)};\n`,
  );
  mkdirSync(new URL("dist/", root), { recursive: true });
  writeFileSync(new URL("dist/THIRD-PARTY-NOTICES.txt", root), notices);
  console.log(`ui: ${(js.length / 1024).toFixed(1)} KB js, ${(css.length / 1024).toFixed(1)} KB css`);
}
