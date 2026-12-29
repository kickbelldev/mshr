// macOS에서 dist/mshr.app을 만든다: 실행 파일, 함께 띄우는 Node 프로그램(bridge.mjs, msh.mjs), 아이콘, Info.plist.
// 저장소를 먼저 빌드한다 (pnpm build && pnpm bundle). 이 컴퓨터에서 쓰는 서명(ad hoc)만 하고 공증은 하지 않는다.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "darwin") throw new Error("mshr.app can only be built on macOS");
const here = fileURLToPath(new URL("./", import.meta.url));
const run = (command, args) => execFileSync(command, args, { cwd: here, stdio: "inherit" });
const { version } = JSON.parse(readFileSync(join(here, "../cli/package.json"), "utf8"));

run("cargo", ["build", "--release", "--locked"]);
const { target_directory } = JSON.parse(execFileSync("cargo", ["metadata", "--format-version", "1", "--no-deps"], { cwd: here, encoding: "utf8" }));

const app = join(here, "dist/mshr.app");
const [programs, resources] = ["MacOS", "Resources"].map((dir) => join(app, "Contents", dir));
rmSync(app, { recursive: true, force: true });
for (const dir of [programs, resources]) mkdirSync(dir, { recursive: true });
copyFileSync(join(target_directory, "release/mshr-desktop"), join(programs, "mshr-desktop"));
copyFileSync(join(here, "dist/bridge.mjs"), join(resources, "bridge.mjs"));
copyFileSync(join(here, "../../plugin/lib/msh.mjs"), join(resources, "msh.mjs"));

// sips는 1024px 그림을 icns로 바로 바꾸지 못하므로 크기별 그림을 만들어 묶는다.
const icons = join(here, "dist/mshr.iconset");
rmSync(icons, { recursive: true, force: true });
mkdirSync(icons);
for (const size of [16, 32, 128, 256, 512]) {
  for (const [scale, suffix] of [[1, ""], [2, "@2x"]]) {
    const pixels = String(size * scale);
    run("sips", ["-z", pixels, pixels, join(here, "icon.png"), "--out", join(icons, `icon_${size}x${size}${suffix}.png`)]);
  }
}
run("iconutil", ["-c", "icns", icons, "-o", join(resources, "mshr.icns")]);
rmSync(icons, { recursive: true });

const info = {
  CFBundleIdentifier: "dev.mshr.desktop", CFBundleName: "mshr", CFBundleDisplayName: "mshr", CFBundleExecutable: "mshr-desktop", CFBundleIconFile: "mshr",
  CFBundlePackageType: "APPL", CFBundleShortVersionString: version, CFBundleVersion: version, LSMinimumSystemVersion: "12.0",
  LSApplicationCategoryType: "public.app-category.developer-tools",
};
writeFileSync(join(app, "Contents/Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${Object.entries(info).map(([key, value]) => `  <key>${key}</key><string>${value}</string>`).join("\n")}
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
`);
run("codesign", ["--force", "--sign", "-", app]);
console.log(app);
