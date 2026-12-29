// 앱이 함께 띄우는 Node 프로그램(bridge/)을 한 파일로 묶는다. 로고는 앱이 그릴 수 있게 SVG 글자 그대로 싣는다.
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

const root = new URL("./", import.meta.url);
await build({
  entryPoints: [fileURLToPath(new URL("bridge/main.ts", root))],
  outfile: fileURLToPath(new URL("dist/bridge.mjs", root)),
  bundle: true,
  loader: { ".svg": "text" },
  platform: "node",
  format: "esm",
  target: "node24",
  jsx: "automatic",
  jsxImportSource: "preact",
  legalComments: "none",
  logLevel: "warning",
});
