import { PLUGIN_NAME, PLUGIN_REPO, rowsOf, type PluginSetup } from "@mshr/core";

/**
 * agy는 GitHub 하위 폴더 주소에서 바로 설치한다 (1.6.5에서 확인). 저장소 주소만 주면 Claude용 plugin/까지 설치하므로 폴더를 못 박는다.
 * agy에는 mshr용 마켓플레이스 등록이 없다 (공식 마켓플레이스만 받는다).
 */
export const PLUGIN_URL = `https://github.com/${PLUGIN_REPO}/tree/main/plugin-antigravity`;

export const pluginSetup: PluginSetup = {
  app: "Antigravity",
  command: "agy",
  places: ["~/.local/bin/agy"],
  installed(cli) {
    const row = rowsOf(cli.read(["plugin", "list", "--json"])).find((p) => p.name === PLUGIN_NAME);
    if (!row) return undefined;
    return { enabled: row.enabled !== false, ...(typeof row.version === "string" ? { version: row.version } : {}) };
  },
  // 설치와 갱신이 같은 명령이다: 이미 있으면 폴더를 통째로 바꾼다.
  install: (cli) => cli.run(["plugin", "install", PLUGIN_URL]),
  enableHint: `agy plugin enable ${PLUGIN_NAME}`,
};
