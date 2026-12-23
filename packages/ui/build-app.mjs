// 지도 화면(app/)을 한 덩어리 JS와 CSS로 묶어 src/app.generated.ts에 문자열로 넣는다.
// src/page.ts가 이것을 HTML에 인라인으로 싣는다 (외부 파일·네트워크 없이 열리게).
// 이 패키지의 build와 typecheck가 먼저 부른다. 생성 파일은 커밋하지 않는다.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("./", import.meta.url);
const out = await build({
  entryPoints: [fileURLToPath(new URL("app/index.ts", root))],
  bundle: true,
  loader: { ".svg": "dataurl" },
  write: false,
  format: "iife",
  globalName: "mshrMap",
  platform: "browser",
  target: "es2020",
  jsx: "automatic",
  jsxImportSource: "preact",
  minify: true,
  legalComments: "none",
  logLevel: "warning",
});
const js = out.outputFiles[0].text;
const css = ["styles.css", "graph.css", "views.css"]
  .map((file) => readFileSync(new URL(`app/${file}`, root), "utf8"))
  .join("\n");
writeFileSync(
  new URL("src/app.generated.ts", root),
  `// 생성 파일: packages/ui/build-app.mjs가 app/에서 만든다. 고치지 말 것.\nexport const MAP_UI_JS = ${JSON.stringify(js)};\nexport const MAP_UI_CSS = ${JSON.stringify(css)};\n`,
);
console.log(`ui: ${(js.length / 1024).toFixed(1)} KB js, ${(css.length / 1024).toFixed(1)} KB css`);
