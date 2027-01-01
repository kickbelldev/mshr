/**
 * 앱의 설정. 설정이 무엇이고 어느 값이 이기는지는 @mshr/settings가 정하고, 여기서는 층(모든 프로젝트의 것은 상태 폴더, 프로젝트의 것은
 * 그 프로젝트의 폴더)을 넘겨 앱에 보내고 앱이 고른 것을 적는다. 앱은 창을 띄우기 전에 언어만 스스로 읽는다(src/lib/words.rs).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { dropProjectTools, removeProject, stateHome, type Project } from "@mshr/project";
import { choose, chosenIn, dropChoices, hasChoices, settingsOf, type Settings } from "@mshr/settings";

/** chosen: 그 자리에서 고른 것만. now: 실제로 쓰는 값. */
export interface Layer { chosen: Partial<Settings>; now: Settings }
/** all: 모든 프로젝트의 기본값. projects: 프로젝트 id마다, 거기서 따로 고른 것과 합친 값. */
export interface SettingsDesk { all: Layer; projects: Record<string, Layer> }

type Placed = Pick<Project, "id" | "dir">;

export function settingsDesk(projects: Placed[]): SettingsDesk {
  const all = stateHome();
  return {
    all: { chosen: chosenIn(all), now: settingsOf(all) },
    projects: Object.fromEntries(projects.map(({ id, dir }) => [id, { chosen: chosenIn(dir), now: settingsOf(all, dir) }])),
  };
}

/** 이 프로젝트의 일에 쓸 값. 프로젝트가 없으면 모든 프로젝트의 기본값이다. */
export const settingsHere = (project?: Placed): Settings => settingsOf(stateHome(), ...(project ? [project.dir] : []));

/** project가 null이면 모든 프로젝트의 기본값을, value가 null이면 고른 것을 없앤다. 그새 지운 프로젝트의 것은 적지 않는다. */
export function setSetting(projects: Placed[], { project, name, value }: { project: string | null; name: string; value: unknown }): void {
  const layer = project === null ? stateHome() : projects.find(({ id }) => id === project)?.dir;
  if (layer) choose(layer, name, value);
}

/** 프로젝트를 목록에서 지울 때 거기서 고른 설정과 허락한 도구도 지운다. */
export function forgetProject(projects: Placed[], id: string): void {
  const project = projects.find((one) => one.id === id);
  if (project) {
    dropChoices(project.dir);
    dropProjectTools(project);
  }
  removeProject(id);
}

/** 0.1.2까지 설정은 desktop/settings.json(언어)과 desktop/drafts.json(요청 창에서 고른 것)에 나뉘어 있었다. 처음 한 번 옮긴다. */
export function adoptOldSettings(): void {
  const home = stateHome();
  if (hasChoices(home)) return;
  const old = (file: string): Record<string, unknown> => {
    try {
      return Object(JSON.parse(readFileSync(join(home, "desktop", file), "utf8"))) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const [{ language }, { apart, review }] = [old("settings.json"), old("drafts.json")];
  // 앞 판은 고르지 않은 것도 기본값(true)으로 적었다. 끈 것만 고른 것이다.
  if (typeof language === "string") choose(home, "language", language);
  if (apart === false) choose(home, "apart", false);
  if (review === false) choose(home, "review", false);
}
