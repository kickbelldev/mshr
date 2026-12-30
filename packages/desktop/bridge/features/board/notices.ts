/**
 * 사용자를 불러야 할 일이 새로 생겼는지 본다: 물음, 볼 계획, 끝남, 실패. 목록(groups.ts)이 정한 까닭(call)이 바뀐 것만 알린다.
 * 창을 보고 있어 알릴 필요가 없는지는 앱(src/app.rs)이 안다.
 */
import type { Group } from "./groups.js";

export interface Notice { key: string; title: string; body: string }
/** gone: 더는 알릴 것이 아닌 일. 띄워 둔 알림을 거둔다. */
export interface News { show: Notice[]; gone: string[] }

export class Notices {
  /** 일마다 마지막으로 본 까닭. 부를 일이 없으면 빈 글이다. */
  private seen?: Map<string, string>;

  /** 처음 읽을 때는 앱을 열기 전에 생긴 것이라 알리지 않는다. 처음 보는 일도 알린다: 물음과 함께 나타나기도 한다. */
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
