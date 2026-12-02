// 실행 지도 UI(packages/cli/ui)를 한 덩어리 JS와 CSS로 묶어 packages/cli/src/ui.generated.ts에 문자열로 넣는다.
// msh map의 HTML과 msh mcp의 앱 화면이 이것을 인라인으로 쓴다 (외부 파일·네트워크 없이 열리게).
// @mshr/cli의 build와 typecheck가 먼저 부른다. 생성 파일은 커밋하지 않는다.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../packages/cli/", import.meta.url);
const out = await build({
  entryPoints: [fileURLToPath(new URL("ui/index.ts", root))],
  bundle: true,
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
const css = readFileSync(new URL("ui/styles.css", root), "utf8");
writeFileSync(
  new URL("src/ui.generated.ts", root),
  `// 생성 파일: scripts/build-ui.mjs가 packages/cli/ui에서 만든다. 고치지 말 것.\nexport const MAP_UI_JS = ${JSON.stringify(js)};\nexport const MAP_UI_CSS = ${JSON.stringify(css)};\n`,
);
console.log(`ui: ${(js.length / 1024).toFixed(1)} KB js, ${(css.length / 1024).toFixed(1)} KB css`);
