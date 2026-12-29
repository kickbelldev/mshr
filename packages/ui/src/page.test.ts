import { describe, expect, it } from "vitest";

import { MAP_UI_JS } from "./app.generated.js";
import { MAP_DATA_TOOL } from "./contract.js";
import { isMapViewUri, MAP_VIEW_URI, mapViewHtml, renderMapHtml, scriptJson } from "./page.js";

describe("map pages", () => {
  it("names the view by its code so hosts that cache screens by address load a new one", () => {
    expect(MAP_VIEW_URI).toMatch(/^ui:\/\/mshr\/map-[0-9a-f]{12}\.html$/);
  });

  it("serves the current view at any address a host saved from an earlier version", () => {
    // ui://mshr/map-799d414d0585.html: main(ef41b00)이 알려 주던 주소. 예전 대화가 이 주소로 다시 읽는다.
    for (const uri of [MAP_VIEW_URI, "ui://mshr/map-799d414d0585.html", "ui://mshr/map.html"]) expect(isMapViewUri(uri)).toBe(true);
    for (const uri of ["ui://mshr/other.html", "ui://mshr/map-xyz.html", "ui://other/map.html", "ui://mshr/map.html?x", undefined]) expect(isMapViewUri(uri)).toBe(false);
  });

  it("embeds the map UI in the view, which reads the map through the app-only tool", () => {
    expect(MAP_UI_JS).toContain(JSON.stringify(MAP_DATA_TOOL));
    const html = mapViewHtml("1.2.3");
    expect(html).toContain("mshrMap.connect");
    expect(html).not.toMatch(/<\/script(?![>])/i);
  });

  it("carries the licenses of what is bundled into it, also in a page that is passed on alone", () => {
    const html = renderMapHtml({ nodes: [], patches: [] } as never);
    for (const notice of [/preact [\d.]+ \(MIT\)/, /marked [\d.]+ \(MIT\)/, "LobeHub Icons (MIT)", "Copyright (c) 2023 LobeHub", "Copyright (c) 2015-present Jason Miller"]) expect(html).toMatch(notice);
  });

  it("carries the data in the one-page HTML without breaking out of its script tag", () => {
    const html = renderMapHtml({ graph: "</script><b>", startedAt: "2026-12-01T00:00:00Z", duration: 1, nodes: [], patches: [], pace: "stop" } as never);
    expect(html).toContain("mshrMap.mount");
    expect(html).toContain("<title>mshr map · &lt;/script&gt;&lt;b&gt;</title>");
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(scriptJson("\u2028")).toBe('"\\u2028"');
  });
});
