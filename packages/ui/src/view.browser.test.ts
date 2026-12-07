/**
 * 실제 브라우저(Chromium)에서 지도 화면의 조작을 확인한다: 배치·스크롤·포커스처럼 DOM 배치가 있어야 보이는 것.
 * 브라우저는 Playwright가 받아 둔 Chromium을 먼저 쓰고, 없으면 설치된 Chrome(CI 러너에 있다)을 쓴다.
 */
import type { MapData, MapNode } from "@mshr/core";
import { type Browser, chromium, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { renderMapHtml } from "./page.js";

let browser: Browser;
beforeAll(async () => {
  browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
});
afterAll(async () => {
  await browser?.close();
});

const node = (id: string, needs: string[], extra: Partial<MapNode> = {}): MapNode => ({
  id,
  title: `Step ${id.toUpperCase()}`,
  kind: "run",
  text: `echo ${id}`,
  needs,
  status: "succeeded",
  origin: 0,
  segments: [{ kind: "run", start: needs.length, end: needs.length + 1, status: "succeeded" }],
  ...extra,
});

/** 직렬 다섯 단계, 마지막은 리드 에이전트를 기다린다. 넓은 화면에서 상세 패널이 열리면 그래프가 세로로 바뀐다. */
const serial: MapData = {
  startedAt: "2026-12-07T00:00:00Z",
  duration: 30,
  pace: "slow",
  patches: [],
  nodes: [
    node("a", []),
    node("b", ["a"]),
    node("c", ["b"]),
    node("d", ["c"]),
    node("e", ["d"], { kind: "agent", text: "do e", status: "ready", route: { kind: "lead" }, owner: "lead agent", segments: [{ kind: "wait", start: 4, status: "waiting" }] }),
  ],
};

async function open(width: number, height: number, data: MapData = serial): Promise<Page> {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.setContent(renderMapHtml(data));
  // 첫 폭 측정과 그에 따른 배치가 끝날 때까지
  await page.waitForFunction(() => document.querySelector(".mm-scroll")?.className.includes("d-"));
  await page.waitForTimeout(400);
  return page;
}

const direction = (page: Page) => page.$eval(".mm-scroll", (el) => (el.className.includes("d-down") ? "down" : "right"));
const inView = (page: Page, id: string) =>
  page.$eval(`[data-node="${id}"]`, (el) => {
    const r = el.getBoundingClientRect();
    return r.top >= 0 && r.bottom <= innerHeight + 1;
  });

describe("map view in a browser", () => {
  it("shows the node a Needs attention button points at on the first press, after the detail panel turns the graph", async () => {
    const page = await open(1060, 550);
    expect(await direction(page)).toBe("right");
    await page.click(".mm-todo-item");
    await page.waitForTimeout(400);
    expect(await direction(page)).toBe("down");
    expect(await inView(page, "e")).toBe(true);
    await page.close();
  });

  it("shows the node again when the same button is pressed again, and choosing in the timeline does not move the page", async () => {
    const page = await open(400, 300);
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => scrollTo(0, 0));
      expect(await inView(page, "e")).toBe(false);
      await page.click(".mm-todo-item");
      await page.waitForTimeout(300);
      expect(await inView(page, "e")).toBe(true);
    }
    await page.$eval(".mm-tl", (el) => el.scrollIntoView());
    const before = await page.evaluate(() => scrollY);
    await page.click(".mm-tl-row >> nth=1");
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => scrollY)).toBe(before);
    await page.close();
  });

  it("keeps keyboard focus on the chosen node when opening its details turns the graph", async () => {
    const page = await open(1060, 550);
    await page.focus('[data-node="c"]');
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    expect(await direction(page)).toBe("down");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.node)).toBe("c");
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.node)).toBe("d");
    await page.close();
  });
});
