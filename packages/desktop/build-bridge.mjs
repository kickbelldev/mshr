// 앱이 함께 띄우는 Node 프로그램(bridge/)을 한 파일로 묶는다. 로고(SVG)와 스킬(SKILL.md)은 글자 그대로 싣는다.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = new URL("./", import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL("bridge/index.ts", root))],
  outfile: fileURLToPath(new URL("dist/bridge.mjs", root)),
  bundle: true,
  loader: { ".svg": "text", ".md": "text" },
  platform: "node",
  format: "esm",
  target: "node24",
  jsx: "automatic",
  jsxImportSource: "preact",
  // SKILL.md의 머리를 읽는 yaml이 CommonJS라 번들 안에서 require를 쓴다.
  banner: { js: 'import { createRequire as __mshCreateRequire } from "node:module";\nconst require = __mshCreateRequire(import.meta.url);' },
  legalComments: "none",
  logLevel: "warning",
});
