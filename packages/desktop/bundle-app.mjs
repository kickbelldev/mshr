// macOS에서 dist/mshr.app을 만든다: 실행 파일, 함께 띄우는 Node 프로그램(bridge.mjs, msh.mjs)과 그것을 돌릴 Node.js, 아이콘, 라이선스 고지, Info.plist.
// 저장소를 먼저 빌드한다 (pnpm build && pnpm bundle). --dmg를 붙이면 나눠줄 dist/mshr-<버전>-arm64.dmg까지 만든다.
//
//   MSHR_SIGN_IDENTITY   "Developer ID Application: 이름 (팀)". 없으면 이 컴퓨터에서만 쓰는 서명(ad hoc)을 한다.
//   MSHR_NOTARY_PROFILE  xcrun notarytool store-credentials로 저장한 이름. 있으면 Apple의 공증을 받아 dmg에 붙인다.
import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { NODE_MACOS, nodeRuntime } from "./node-runtime.mjs";
import { TARGET, writeNotices } from "./notices.mjs";

if (process.platform !== "darwin") throw new Error("mshr.app can only be built on macOS");
const here = fileURLToPath(new URL("./", import.meta.url));
const run = (command, args, env = {}) => execFileSync(command, args, { cwd: here, stdio: "inherit", env: { ...process.env, ...env } });
const { MSHR_SIGN_IDENTITY: identity, MSHR_NOTARY_PROFILE: profile } = process.env;
const dmg = process.argv.includes("--dmg");
if (profile && !(identity && dmg)) throw new Error("Notarizing needs MSHR_SIGN_IDENTITY and --dmg");
const { version } = JSON.parse(readFileSync(join(here, "../cli/package.json"), "utf8"));

// 오류 글에 들어가는 소스 경로에서 만든 사람의 홈 폴더를 지운다.
run("cargo", ["build", "--release", "--locked", "--target", TARGET], { CARGO_ENCODED_RUSTFLAGS: `--remap-path-prefix=${homedir()}=~` });
const { target_directory } = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], { cwd: here, encoding: "utf8" }));

const app = join(here, "dist/mshr.app");
const [programs, helpers, resources] = ["MacOS", "Helpers", "Resources"].map((dir) => join(app, "Contents", dir));
// msh는 제 옆의 ../skills/에서 안내 문서를 찾으므로 플러그인과 같은 모양으로 둔다.
const msh = join(resources, "lib/msh.mjs");
rmSync(app, { recursive: true, force: true });
for (const dir of [programs, helpers, resources, dirname(msh)]) mkdirSync(dir, { recursive: true });
copyFileSync(join(target_directory, TARGET, "release/mshr-desktop"), join(programs, "mshr-desktop"));
copyFileSync(join(here, "dist/bridge.mjs"), join(resources, "bridge.mjs"));
copyFileSync(join(here, "../../plugin/lib/msh.mjs"), msh);
cpSync(join(here, "../../skills"), join(resources, "skills"), { recursive: true });
for (const file of [join(programs, "mshr-desktop"), join(resources, "bridge.mjs"), msh]) {
  if (readFileSync(file).includes(homedir())) throw new Error(`${file} contains the path of your home folder`);
}
const node = await nodeRuntime();
copyFileSync(node.program, join(helpers, "node"));
copyFileSync(join(here, "../../LICENSE"), join(resources, "LICENSE.txt"));
copyFileSync(node.license, join(resources, "NODE-LICENSE.txt"));
await writeNotices(resources);

// sips는 1024px 그림을 icns로 바로 바꾸지 못하므로 크기별 그림을 만들어 묶는다.
// 1x용 16px과 32px 그림은 넣지 않는다. 넣으면 macOS 27이 1x 화면에서 작은 아이콘을 줄여 회색 판 위에 얹는다(27.2.1에서 확인). 없으면 다른 그림을 줄여 쓴다.
const icons = join(here, "dist/mshr.iconset");
rmSync(icons, { recursive: true, force: true });
mkdirSync(icons);
for (const size of [16, 32, 128, 256, 512]) {
  for (const [scale, suffix] of [[1, ""], [2, "@2x"]]) {
    if (scale === 1 && size < 128) continue;
    const pixels = String(size * scale);
    run("sips", ["-z", pixels, pixels, join(here, "icon.png"), "--out", join(icons, `icon_${size}x${size}${suffix}.png`)]);
  }
}
run("iconutil", ["-c", "icns", icons, "-o", join(resources, "mshr.icns")]);
rmSync(icons, { recursive: true });

// 앱이 할 줄 아는 말을 적어 두어야 macOS가 넣는 메뉴 항목과 파일 고르는 창도 컴퓨터의 언어로 나온다.
const languages = ["en", ...readdirSync(join(here, "words")).map((name) => name.replace(".json", ""))];
const info = {
  CFBundleIdentifier: "dev.mshr.desktop", CFBundleName: "mshr", CFBundleDisplayName: "mshr", CFBundleExecutable: "mshr-desktop", CFBundleIconFile: "mshr",
  CFBundlePackageType: "APPL", CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: NODE_MACOS,
  NSHumanReadableCopyright: /^Copyright.*$/m.exec(readFileSync(join(here, "../../LICENSE"), "utf8"))[0],
  LSApplicationCategoryType: "public.app-category.developer-tools",
};
writeFileSync(join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(info).map(([key, value]) => `  <key>${key}</key><string>${value}</string>`).join("\n")}
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleLocalizations</key><array>${languages.map((language) => `<string>${language}</string>`).join("")}</array>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
// Node는 다시 서명하지 않는다. nodejs.org의 서명에 V8이 코드를 만들어 돌리는 데 필요한 권한이 들어 있다.
run("codesign", ["--verify", "--strict", join(helpers, "node")]);
const sign = (path, ...options) => run("codesign", ["--force", "--sign", identity ?? "-", ...(identity ? ["--timestamp", ...options] : []), path]);
sign(app, "--options", "runtime");
run("codesign", ["--verify", "--strict", app]);
// 앱의 에이전트는 이 안내부터 읽는다. 빠졌으면 앱을 내놓지 않는다.
for (const part of [[], ["inspect"], ["clients"]]) execFileSync(join(helpers, "node"), [msh, "skill", ...part], { stdio: ["ignore", "ignore", "inherit"] });
console.log(app);

if (dmg) {
  const disk = join(here, "dist/disk");
  const image = join(here, `dist/mshr-${version}-arm64.dmg`);
  rmSync(disk, { recursive: true, force: true });
  mkdirSync(disk);
  cpSync(app, join(disk, "mshr.app"), { recursive: true, verbatimSymlinks: true });
  symlinkSync("/Applications", join(disk, "Applications"));
  run("hdiutil", ["create", "-volname", "mshr", "-srcfolder", disk, "-format", "UDZO", "-ov", image]);
  rmSync(disk, { recursive: true });
  sign(image);
  if (profile) {
    run("xcrun", ["notarytool", "submit", image, "--keychain-profile", profile, "--wait"]);
    run("xcrun", ["stapler", "staple", image]);
    run("spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", "--verbose", image]);
  } else console.warn("Not notarized: on other Macs, Gatekeeper blocks this app until the user allows it in System Settings.");
  console.log(image);
}
