import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PluginInfo } from "@mshr/core";

/**
 * 이 msh가 mshr 플러그인 폴더에서 도는지. 플러그인의 msh는 plugin/lib/msh.mjs 한 파일이라
 * 그 위 폴더에 플러그인 매니페스트(.claude-plugin/plugin.json)가 있다. npm으로 설치한 msh(dist/)에는 없다.
 * 환경 변수로 짐작하지 않고 지금 도는 파일의 위치에서 정한다.
 */
export function runningPlugin(from: string = import.meta.url): PluginInfo | undefined {
  const root = dirname(dirname(fileURLToPath(from)));
  try {
    const { name } = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8")) as { name?: unknown };
    return typeof name === "string" && name ? { root, name } : undefined;
  } catch {
    return undefined;
  }
}
