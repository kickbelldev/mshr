import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { replaceFile } from "@mshr/core";

/**
 * 사용자가 고르는 설정. 무엇이 있는지, 고르지 않았을 때의 값, 고른 것을 적는 파일, 어느 층의 값이 이기는지를 여기서만 정한다.
 * 층은 settings.json이 놓인 폴더 하나다. 그 폴더가 누구의 것인지(전역, 프로젝트)는 모르고, 부르는 쪽이 약한 층부터 차례로 넘긴다.
 *
 * 설정은 다음 일에도 이어지는 기본값이다. 마지막에 고른 것(에이전트, 모델)과 쓰던 글은 설정이 아니라 앱의 desktop/drafts.json에 있고,
 * 프로젝트를 이루는 것(폴더, 준비 명령, 고른 스킬)은 @mshr/project에 있다.
 */
interface Item<T> {
  /** 아무 층에서도 고르지 않았을 때 */
  initial: T;
  fits: (value: unknown) => boolean;
  /** 맨 아래 층에서만 고른다. 위층에 적혀 있어도 보지 않는다. */
  everywhere?: true;
}
/** 어디에서 고칠까. auto: 에이전트가 일을 보고 정한다. true: 언제나 worktree에서. false: 언제나 내 폴더에서 바로. */
export type Apart = "auto" | boolean;
const flag = (initial: boolean): Item<boolean> => ({ initial, fits: (value) => typeof value === "boolean" });

/** 설정을 더할 때는 여기에 한 줄을 더한다. 화면이 받는 모양은 앱의 src/features/settings/wire.rs에 있는 Settings다. */
const ITEMS = {
  /** 화면의 언어. null이면 컴퓨터의 언어를 따른다. */
  language: { initial: null, fits: (value) => typeof value === "string", everywhere: true } as Item<string | null>,
  /** 내 폴더를 바로 고칠지 worktree에서 고칠지. */
  apart: { initial: "auto", fits: (value) => value === "auto" || typeof value === "boolean" } as Item<Apart>,
  /** 계획을 먼저 보고 시작한다. */
  review: flag(true),
  /** worktree에서 고친 것을 사용자가 확인한 뒤 반영한다. 끄면 잘 끝난 일은 바로 반영한다. */
  confirm: flag(true),
};

export type Settings = { [K in keyof typeof ITEMS]: (typeof ITEMS)[K]["initial"] };

const file = (layer: string) => join(layer, "settings.json");
const names = Object.keys(ITEMS) as (keyof Settings)[];

/** 파일에 적힌 그대로. 새 판이 적은 모르는 설정도 들어 있다. */
function written(layer: string): Record<string, unknown> {
  try {
    const all: unknown = JSON.parse(readFileSync(file(layer), "utf8"));
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 이 층에서 고른 것만. */
export function chosenIn(layer: string): Partial<Settings> {
  const all = written(layer);
  return Object.fromEntries(names.filter((name) => ITEMS[name].fits(all[name])).map((name) => [name, all[name]]));
}

/** 실제로 쓸 값. 뒤에 넘긴 층이 이긴다. */
export function settingsOf(...layers: string[]): Settings {
  const initial = Object.fromEntries(names.map((name) => [name, ITEMS[name].initial]));
  const chosen = layers.map((layer, i) => Object.fromEntries(Object.entries(chosenIn(layer)).filter(([name]) => !i || !ITEMS[name as keyof Settings].everywhere)));
  return Object.assign(initial, ...chosen) as Settings;
}

/** null이면 고르지 않은 것으로 돌린다. 모르는 설정이나 맞지 않는 값이면 적지 않고 던진다. */
export function choose(layer: string, name: string, value: unknown): void {
  if (!Object.hasOwn(ITEMS, name)) throw new Error(`there is no setting called ${name}`);
  if (value !== null && !ITEMS[name as keyof Settings].fits(value)) throw new Error(`${JSON.stringify(value)} is not a value of the setting ${name}`);
  const { [name]: _, ...rest } = written(layer);
  mkdirSync(layer, { recursive: true });
  replaceFile(file(layer), JSON.stringify(value === null ? rest : { ...rest, [name]: value }, null, 1) + "\n");
}

export const hasChoices = (layer: string): boolean => existsSync(file(layer));
export const dropChoices = (layer: string): void => rmSync(file(layer), { force: true });
