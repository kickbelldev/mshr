// 플러그인 매니페스트(Claude, Codex, Antigravity)가 공유하는 메타데이터와 경로.
// scripts/bundle.mjs가 이 값으로 세 매니페스트의 공통 필드를 맞추고, 플랫폼 고유 필드는 그대로 둔다.

export const PLUGIN_META = {
  name: "mshr",
  author: "kickbelldev",
  homepage: "https://github.com/kickbelldev/mshr",
  repository: "https://github.com/kickbelldev/mshr",
  license: "MIT",
  keywords: ["task-graph", "dag", "agents", "build", "mcp"],
  prompts: [
    "Run this project's build, lint and tests as an msh task graph",
    "Show the mshr run map",
  ],
};

export const MANIFESTS = [
  "plugin/.claude-plugin/plugin.json",
  "plugin/.codex-plugin/plugin.json",
  "plugin-antigravity/.antigravity-plugin/plugin.json",
];

/** 매니페스트 객체에 CLI version과 PLUGIN_META의 공통 필드를 반영한다. 플랫폼 고유 필드는 보존한다. */
export function syncManifest(manifest, version, path, meta = PLUGIN_META) {
  if (path && typeof path === "object") {
    meta = path;
    path = undefined;
  }
  const hasInterface = Boolean(manifest.interface && typeof manifest.interface === "object");
  const next = {
    ...manifest,
    name: meta.name,
    version,
    author: {
      ...(typeof manifest.author === "object" && manifest.author !== null ? manifest.author : {}),
      name: meta.author,
    },
    homepage: meta.homepage,
    repository: meta.repository,
    license: meta.license,
    keywords: [...meta.keywords],
  };
  if (path === "plugin/.codex-plugin/plugin.json" || hasInterface) {
    next.interface = {
      ...(hasInterface ? manifest.interface : {}),
      developerName: meta.author,
      websiteURL: meta.homepage,
      defaultPrompt: [...meta.prompts],
    };
  }
  if (path === "plugin-antigravity/.antigravity-plugin/plugin.json" || Object.hasOwn(manifest, "suggestedPrompts")) {
    next.suggestedPrompts = [...meta.prompts];
  }
  return next;
}
