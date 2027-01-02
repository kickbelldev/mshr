// 앱에 묶이는 것들의 라이선스 고지: Rust 크레이트(cargo-about), npm 패키지(scripts/notices.mjs), Rust 표준 라이브러리. Node.js의 글은 bundle-app.mjs가 그 배포본에서 옮긴다.
// 혼자 돌리면 dist/에 만든다: node notices.mjs   (cargo install --locked cargo-about --features cli)
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { noticesOf, noticesText } from "../../scripts/notices.mjs";

const here = fileURLToPath(new URL("./", import.meta.url));
const root = join(here, "../..");
/** 나눠주는 앱은 Apple 실리콘용 하나다. */
export const TARGET = "aarch64-apple-darwin";

/** 앱이 싣는 JS: bridge.mjs, msh.mjs, 그리고 msh.mjs가 문자열로 싣는 지도 화면. */
export async function bundledInApp() {
  const { metafile } = await build({
    absWorkingDir: root, entryPoints: ["packages/desktop/bridge/main.ts", "packages/cli/dist/index.js", "packages/ui/app/index.ts"],
    outdir: "unused", write: false, metafile: true, bundle: true, logLevel: "error",
    platform: "node", format: "esm", jsx: "automatic", jsxImportSource: "preact", loader: { ".svg": "text", ".md": "text" },
  });
  return noticesOf(metafile);
}

/** dir에 고지 파일들을 쓴다. */
export async function writeNotices(dir) {
  const read = (command, args) => execFileSync(command, args, { cwd: here, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "inherit"] });
  const crates = read("cargo", ["about", "generate", "--locked", "--fail", "--target", TARGET, "about.hbs"]);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "THIRD-PARTY-NOTICES.txt"), `mshr is MIT licensed. The app includes the third-party software below.
The Rust standard library's notices are in RUST-STANDARD-LIBRARY.html next to this file.
Node.js and the libraries inside it are covered by NODE-LICENSE.txt, also next to this file.
The source of each Rust crate, unmodified, is at the address after its name.

${noticesText(await bundledInApp())}
${crates.trim()}
`);
  copyFileSync(join(read("rustc", ["--print", "sysroot"]).trim(), "share/doc/rust/COPYRIGHT-library.html"), join(dir, "RUST-STANDARD-LIBRARY.html"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await writeNotices(join(here, "dist"));
