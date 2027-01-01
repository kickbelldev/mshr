/** 지도: 보고 있는 일의 그래프와 물음, 리드가 한 말. 다시 읽는 규칙은 Claude·ChatGPT 화면과 같은 코드(packages/ui/app/bridge.ts의 follow)다. */
import { follow, MapState } from "../../../../ui/app/bridge.js";
import { selectionIn, targetOf, type Controls } from "../../../../ui/app/format.js";
import type { MapReply } from "../../../../ui/src/contract.js";
import type { Actions, App, Replied } from "../../app.js";
import type { Place } from "../../entities/work/place.js";
import { haltOf } from "../../entities/work/state.js";
import { say } from "../../lib/words.js";
import { rowsOf, sceneOf, type Look, type Scene } from "./scene.js";

export type MapOutput = { scene: Scene } | Replied;
export interface MapCommands {
  width: { width: number };
  select: { id: string | null };
  fold: { id: string };
  /** 물음을 펼친 카드를 그려 보니 높이가 이만큼이다. */
  height: { key: string; height: number };
  reply: { key: string; kind: "answer" | "approve" | "reject"; text: string; /** 승인하며 고른 안 */ choice?: string };
}

export function mapFeature({ here, leads, send, paint }: App<MapOutput>, call: (name: string, args: object) => Promise<unknown>) {
  let controls: Controls = {};
  let target = "";
  const fresh = (width: number): Look => ({ width, picked: null, unfolded: {}, heights: {} });
  let look = fresh(0);

  const state = new MapState();
  const { draw, refresh, stop } = follow(({ data, controls: given }) => {
    [here.map, controls] = [data, given];
    // 계획이 바뀌면 고른 것도 처음부터.
    const now = here.map ? targetOf(here.map, controls) : "";
    if (now !== target) look = fresh(look.width);
    target = now;
    look.picked = here.map && selectionIn(here.map.nodes, look.picked);
    paint();
  }, state, {
    rest: 10_000,
    call,
    // 이 앱에서 맡긴 일이면 멈춘 리드를 답과 함께 다시 돌린다.
    tellLead: async (text) => { const { lead } = here; return !!lead && leads.wake(lead.id, text); },
  });

  const actions: Actions<MapCommands> = {
    width: ({ width }) => { if (look.width !== width) { look.width = width; paint(); } },
    select: ({ id }) => {
      look.picked = here.map?.nodes.find((n) => n.id === id && n.status !== "removed") ?? null;
      paint();
    },
    fold: ({ id }) => { look.unfolded = { ...look.unfolded, [id]: !look.unfolded[id] }; paint(); },
    height: ({ key, height }) => { look.heights[key] = height; paint(); },
    reply: ({ key, kind, text, choice }) => {
      const answer = (ok: boolean, closed: boolean, note: string) => send({ replied: { key, ok, closed, note } });
      const node = here.map?.nodes.find((n) => n.ask === key);
      const reply: MapReply | undefined = kind === "answer" ? { kind, message: key, text } : node && { kind, node: node.id, ask: key, text, ...(choice !== undefined ? { choice } : {}) };
      if (!controls.onReply || !reply) return answer(false, true, say("Nothing was sent: this was already answered."));
      controls.onReply(reply).then((r) => answer(r.ok, !!r.closed, r.note), (e: Error) => answer(false, false, e.message));
    },
  };

  return {
    actions, refresh, stop,
    go(place: Place) {
      state.target(place);
      draw();
      refresh();
    },
    /** 고른 태스크 */
    picked: () => (look.picked ? here.map?.nodes.find((n) => n.id === look.picked!.id) : undefined),
    rows: (ids: string[]) => (here.map ? rowsOf(here.map, ids) : []),
    draw() {
      const { lead, run, map } = here;
      const draft = lead && here.draftOf(lead);
      const halt = lead && haltOf(lead, run, draft);
      const scene = sceneOf(map, controls, look, lead && {
        ...lead, halt, run: run?.state, draft,
        where: here.where(lead), ready: here.isOver(lead) || halt === "stalled" || halt === "capped", clashes: here.clashes.of(lead),
      }, here.home, here.at.plan ? undefined : here.work?.title);
      if (scene.map && look.width > 0) look.shown = { width: look.width, direction: scene.map.direction };
      send({ scene });
    },
  };
}
