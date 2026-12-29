import { MARKETPLACE_NAME, PLUGIN_ID, PLUGIN_REPO, rowsOf, type AppCli, type PluginSetup } from "@mshr/core";

/** Claude Code에 등록된 mshr 마켓플레이스. source는 github(repo)·git(url)·directory(path) 중 하나다. */
const marketplace = (cli: AppCli) => rowsOf(cli.read(["plugin", "marketplace", "list", "--json"])).find((m) => m.name === MARKETPLACE_NAME);

/** 사용자 범위(모든 프로젝트)에 설치한다. 프로젝트 범위 설치는 그 프로젝트의 것이라 보지도 바꾸지도 않는다. */
export const pluginSetup: PluginSetup = {
  app: "Claude Code",
  command: "claude",
  places: ["~/.local/bin/claude"],
  installed(cli) {
    const row = rowsOf(cli.read(["plugin", "list", "--json"])).find((p) => p.id === PLUGIN_ID && p.scope === "user");
    if (!row) return undefined;
    const source = marketplace(cli);
    const from = source?.repo === PLUGIN_REPO ? undefined : (source?.path ?? source?.url ?? source?.repo);
    return {
      enabled: row.enabled !== false,
      ...(typeof row.version === "string" ? { version: row.version } : {}),
      ...(typeof from === "string" ? { from } : {}),
    };
  },
  install(cli, before) {
    // 같은 이름을 다른 출처로 다시 등록하면 Claude Code가 거절한다. 이미 있으면 그 출처를 그대로 쓰고 새로 고친다.
    if (marketplace(cli)) cli.run(["plugin", "marketplace", "update", MARKETPLACE_NAME]);
    else cli.run(["plugin", "marketplace", "add", PLUGIN_REPO]);
    cli.run(["plugin", before ? "update" : "install", PLUGIN_ID, "--scope", "user"]);
  },
  enableHint: `claude plugin enable ${PLUGIN_ID}`,
};
