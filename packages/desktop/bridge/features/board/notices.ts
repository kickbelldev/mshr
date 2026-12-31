/**
 * 사용자를 불러야 할 일이 새로 생겼는지 본다: 물음, 볼 계획, 끝남, 실패. 목록(groups.ts)이 정한 까닭(call)이 바뀐 것만 알린다.
 * 백본에 하나만 있어, 창이 있든 없든 한 가지 일은 한 번만 알린다. 창이 있으면 창이, 없으면 백본이 띄운다(main.ts).
 * 창을 보고 있어 알릴 필요가 없는지는 창(src/features/board/mod.rs)이 안다.
 */
import type { Backbone } from "../../backbone.js";
import { draftedBy } from "../../entities/work/drafts.js";
import { groupsOf, type Group } from "./groups.js";

export interface Notice { key: string; title: string; body: string }
/** gone: 더는 알릴 것이 아닌 일. 띄워 둔 알림을 거둔다. */
export interface News { show: Notice[]; gone: string[] }

/** 부를 일을 찾을 목록. 오래전에 시작한 일은 끝나면서 접힌다. 접힌 일도 알린다. */
export function callsIn({ runs, leads, works, projects, clashes }: Backbone): Group[] {
  const drafted = draftedBy(leads);
  return groupsOf({
    runs, leads, works, projects, wide: new Set(["", ...projects.map(({ id }) => id)]), at: "", now: Date.now(),
    draftOf: ({ id }) => (drafted.has(id) ? id : undefined), clashed: (lead) => !!clashes.of(lead),
  });
}

export class Notices {
  /** 일마다 마지막으로 본 까닭. 부를 일이 없으면 빈 글이다. */
  private seen?: Map<string, string>;

  /** 처음 읽을 때는 백본이 뜨기 전에 생긴 것이라 알리지 않는다. 처음 보는 일도 알린다: 물음과 함께 나타나기도 한다. */
  read(groups: Group[]): News {
    const seen = this.seen;
    // 목록을 잠깐 읽지 못해 빠진 일도 잊지 않는다. 돌아왔을 때 새 일로 보인다.
    const now = new Map(seen);
    const news: News = { show: [], gone: [] };
    for (const { key, title, call } of groups.flatMap((group) => group.works)) {
      const id = call?.id ?? "";
      const before = seen?.get(key);
      now.set(key, id);
      if (!seen || before === id) continue;
      if (call) news.show.push({ key, title: `${title} · ${call.what}`, body: call.says });
      else if (before) news.gone.push(key);
    }
    this.seen = now;
    return news;
  }
}
