/** 기능들이 함께 쓰는 것. 기능은 서로를 부르지 않고 여기의 것만 부른다. 두 기능이 만나는 곳은 desk.ts가 잇는다. */
import type { Place } from "./entities/work/place.js";
import type { Leads } from "./entities/lead/leads.js";
import type { Backbone } from "./backbone.js";
import type { Here } from "./here.js";
import type { Env } from "./lib/env.js";
import { fromCore } from "./lib/words.js";

/** key: 어느 물음의 답인가. 비었으면 단추로 시킨 일이, proposal이면 풀 리퀘스트를 올리는 일이 끝난 것이다. */
export interface Replied { replied: { key: string; ok: boolean; closed: boolean; note: string } }

/** Output: 그 기능이 앱에 보내는 것. */
export interface App<Output extends object = never> {
  backbone: Backbone;
  here: Here;
  leads: Leads;
  /** 사용자의 로그인 셸이 갖는 환경. envNow는 아직 읽지 못했으면 앱의 것이다. */
  env: Promise<Env>;
  envNow: () => Env;

  send: (output: Output) => void;
  /** 지난번과 다를 때만 보낸다. */
  sendNew: (output: Output) => void;
  /** 시킨 일이 어떻게 됐는지 알린다. */
  reply: (ok: boolean, note: string, key?: string) => void;
  fail: (error: unknown, key?: string) => void;

  /** 이 일을 연다. */
  open: (place: Place) => void;
  /** 목록을 다시 읽는다. */
  list: () => Promise<void>;
  /** 보고 있는 일이 바꾼 것을 다시 견준다. */
  compare: () => Promise<void>;
  /** 화면을 다시 그린다. */
  paint: () => void;
}

/** 명령의 이름마다 함께 오는 것. 기능마다 하나씩 적고, 앱의 같은 기능에 있는 Command(src/features/<기능>/wire.rs)와 짝이다. */
export type Actions<Commands> = { [K in keyof Commands]: (command: Commands[K]) => void };

/** 화면에 보일 이유. msh의 오류는 소문자로 시작한다. */
export const failure = (error: unknown): string => fromCore((error as Error).message).replace(/^[a-z]/, (first) => first.toUpperCase());
