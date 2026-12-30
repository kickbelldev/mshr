/** 설정을 고른다. */
import type { Actions, App } from "../../app.js";
import { setSetting } from "./settings.js";

export interface SettingsCommands {
  /** 설정 하나를 고른다. project가 null이면 모든 프로젝트의 기본값이고, value가 null이면 고른 것을 없앤다. */
  set: { project: string | null; name: string; value: unknown };
}

export function settingsFeature({ here, list }: App) {
  const actions: Actions<SettingsCommands> = {
    set: (choice) => {
      try {
        setSetting(here.projects, choice);
      } catch (e) {
        process.stderr.write(`mshr: could not save the setting ${choice.name}: ${(e as Error).message}\n`);
      }
      void list();
    },
  };
  return { actions };
}
