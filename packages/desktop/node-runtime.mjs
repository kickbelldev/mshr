// 앱에 싣는 Node.js. 받는 사람이 따로 깔지 않아도 되게, nodejs.org가 서명해 내는 macOS용 실행 파일을 그대로 넣는다.
// 판을 올릴 때는 둘을 함께 바꾼다: https://nodejs.org/dist/v<판>/SHASUMS256.txt의 node-v<판>-darwin-arm64.tar.xz 줄.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const NODE_VERSION = "24.24.0";
const SHA256 = "b44dda7ea8b483f634fc68905757ce3f75f20a52467d748a12dfc364eb605960";
/** Node 24가 도는 가장 낮은 macOS (Node의 BUILDING.md). */
export const NODE_MACOS = "13.5";

const dist = fileURLToPath(new URL("dist/", import.meta.url));

/** 실행 파일과 라이선스 글의 자리. 한 번 받은 것은 dist/에 두고 다시 쓴다. */
export async function nodeRuntime() {
  const name = `node-v${NODE_VERSION}-darwin-arm64`;
  const archive = join(dist, `${name}.tar.xz`);
  if (!existsSync(archive)) {
    const url = `https://nodejs.org/dist/v${NODE_VERSION}/${name}.tar.xz`;
    const reply = await fetch(url);
    if (!reply.ok) throw new Error(`${url}: ${reply.status} ${reply.statusText}`);
    mkdirSync(dist, { recursive: true });
    writeFileSync(`${archive}.part`, Buffer.from(await reply.arrayBuffer()));
    renameSync(`${archive}.part`, archive);
  }
  const got = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (got !== SHA256) {
    rmSync(archive);
    throw new Error(`${name}.tar.xz does not match its checksum: ${got}`);
  }
  execFileSync("tar", ["-xf", archive, "-C", dist, `${name}/bin/node`, `${name}/LICENSE`], { stdio: "inherit" });
  return { program: join(dist, name, "bin/node"), license: join(dist, name, "LICENSE") };
}
