import { MARKETPLACE_NAME, PLUGIN_ID, PLUGIN_REPO, rowsOf, type AppCli, type PluginSetup } from "@mshr/core";

type Source = { sourceType?: unknown; source?: unknown };

/** Codex에 등록된 mshr 마켓플레이스의 출처. 등록되지 않았으면 undefined. */
function marketplace(cli: AppCli): Source | undefined {
  const list = cli.read(["plugin", "marketplace", "list", "--json"]) as { marketplaces?: unknown };
  const row = rowsOf(list?.marketplaces).find((m) => m.name === MARKETPLACE_NAME);
  return row && ((row.marketplaceSource as Source | undefined) ?? {});
}

/** Codex CLI와 ChatGPT 데스크톱의 Codex는 같은 설정(~/.codex)을 쓴다: 한 번 설치하면 둘 다 보인다. */
export const pluginSetup: PluginSetup = {
  app: "Codex / ChatGPT desktop",
  command: "codex",
  places: ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"],
  installed(cli) {
    const list = cli.read(["plugin", "list", "--json"]) as { installed?: unknown };
    const row = rowsOf(list?.installed).find((p) => p.pluginId === PLUGIN_ID);
    if (!row) return undefined;
    const from = (row.marketplaceSource as Source | undefined)?.source;
    return {
      enabled: row.enabled !== false,
      ...(typeof row.version === "string" ? { version: row.version } : {}),
      ...(typeof from === "string" && !from.includes(`github.com/${PLUGIN_REPO}`) ? { from } : {}),
    };
  },
  install(cli) {
    // marketplace add는 같은 이름의 출처를 묻지 않고 바꾼다. 이미 있으면 등록하지 않고, Git 출처만 새로 받는다 (폴더 출처는 늘 최신이다).
    const source = marketplace(cli);
    if (!source) cli.run(["plugin", "marketplace", "add", PLUGIN_REPO]);
    else if (source.sourceType === "git") cli.run(["plugin", "marketplace", "upgrade", MARKETPLACE_NAME]);
    // 설치와 갱신이 같은 명령이다.
    cli.run(["plugin", "add", PLUGIN_ID]);
  },
  enableHint: `set enabled = true under [plugins."${PLUGIN_ID}"] in ~/.codex/config.toml`,
};
