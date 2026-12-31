/** 결과: 보고 있는 일이 바꾼 코드와 만든 파일. 바뀐 파일의 목록을 먼저 보내고, 내용은 파일마다 따로 보낸다. */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import { physical } from "@mshr/core";
import { isInside, openContext, placeOfWork, placesOf } from "@mshr/project";
import type { Actions, App, Replied } from "../../app.js";
import type { Lead } from "../../entities/lead/leads.js";
import { treesOf } from "../../entities/work/folders.js";
import { tilde } from "../../lib/env.js";
import { pathsOf, samePath } from "../../lib/links.js";
import { openFile, openPlace } from "../../lib/openers.js";
import type { Page } from "../../lib/page.js";
import { say } from "../../lib/words.js";
import { byTask, changesOf, saidOf, sheetOf, type Changes, type Compared, type Remark, type Sheet, type Shown } from "./changes.js";
import { pageOf, sortOut } from "./results.js";
import { keepResults } from "./save.js";

export type ResultsOutput =
  /** 보고 있는 일이 바꾼 코드. 바뀐 것이 없거나 알 수 없으면 null. */
  | { changes: Changes | null }
  | { sheet: Sheet }
  | { page: Page }
  /** 링크가 가리킨 결과. 결과 탭에서 이것을 보인다. */
  | { turn: string }
  | Replied;
export interface ResultsCommands {
  /** 많이 바뀌어 접어 둔 파일을 펼친다. */
  unfold: { path: string };
  /** 결과에서 이 파일을 본다. 고친 내용이 바뀌면 새로 보낸다. null이면 코드를 본다. */
  see: { path: string | null };
  /** 폴더 없이 맡긴 일의 결과를 이 폴더에 저장한다. all: 중간 자료까지. */
  keep: { to: string; all: boolean };
  /** 결과 파일을 늘 여는 앱에서 연다. */
  view: { path: string };
  /** 글에서 누른, 파일로 가는 링크를 따라간다. */
  follow: { file: string };
  /** 보고 있는 일의 결과를 이 프로젝트의 컨텍스트에 넣는다. */
  share: { project: string; all: boolean };
}

/** 한 번에 읽는 파일 수 */
const ABREAST = 8;

/** worktree의 파일이 사용자의 폴더에서는 어디에 있는가. */
function ownPath({ trees = [] }: Lead, path: string): string {
  const tree = trees.find((tree) => isInside(path, tree.path));
  return tree ? join(tree.repo, relative(tree.path, path)) : path;
}
/** 전과 후로 볼 것이 있는 파일. 새로 만든 글은 내용이 곧 바뀐 것이다. */
const compares = ({ kind, how }: Shown) => kind === "code" || (how !== "added" && (kind === "doc" || kind === "table"));

/** changed: 바뀐 것을 다시 견줬다. shared: 결과를 컨텍스트에 넣었다. */
export function resultsFeature({ here, env, envNow, send, sendNew, reply, fail, paint }: App<ResultsOutput>, { changed, shared }: { changed: () => Promise<void>; shared: () => unknown }) {
  /** 마지막으로 견준 것과, 무엇과 무엇을 견줬는지. */
  let compared: Compared | null = null;
  let pair = "";
  let turn = 0;
  /** 앱에 보인 대로: 고친 태스크와 볼 차례까지 정한 것. */
  let given: Changes | null = null;
  /** 사용자가 보고 있는 결과와, 마지막으로 보낸 때의 내용. */
  let seen: string | null = null;
  let paged = "";
  /** 앱이 갖고 있는 파일의 내용(key)과, 사용자가 펼친 큰 파일. */
  const sheets = new Map<string, string>();
  const opened = new Set<string>();

  /** 바뀐 파일마다 그것을 고친 태스크를 붙이고 볼 차례로 놓는다. 태스크의 이름은 지도에 있다. */
  function sorted(lead: Lead, { changes, sources }: Compared): Changes {
    const { map, viewed, records } = here;
    const wrote = viewed ? records.wrote(map!.nodes, viewed) : new Map<string, Set<string>>();
    const needs = new Map(map?.nodes.map((n) => [n.id, n.needs]));
    const plain = [...sources.values()].some(({ own }) => own);
    // 이어서 시킨 일의 보고가 앞서 말한 결과를 다시 부르지 않아도 그것은 여전히 결과다.
    const said = lead.talk().filter(({ mine }) => !mine).map(({ text }) => text).join("\n");
    const { files, ...rest } = sortOut(byTask(changes, wrote, (id) => map?.nodes.find((n) => n.id === id)?.title ?? id), { wrote, needs, said, plain });
    const taken = here.where(lead)?.at === "folder";
    return { ...rest, files: taken ? files.map((file) => ({ ...file, at: ownPath(lead, file.at) })) : files };
  }
  /** 바뀐 파일과, 그 파일을 고친 태스크를 보낸다. */
  function tell() {
    const { lead } = here;
    given = lead && compared ? sorted(lead, compared) : null;
    sendNew({ changes: given });
  }

  /** 보고 있는 결과를, 바뀌었으면 보낸다. 글에 넣은 그림만 바뀌어도 다시 그려야 한다. */
  async function turnPage() {
    const file = given?.files.find(({ path }) => path === seen);
    if (!file || !compared || !given) return;
    const key = JSON.stringify([file.path, file.key, given.files.filter(({ kind }) => kind === "image").map(({ path, key, step }) => [path, key, step])]);
    if (key === paged) return;
    paged = key;
    const page = await pageOf(file.path, { changes: given, sources: compared.sources });
    if (page && paged === key) send({ page });
  }

  /** 바뀐 코드를 다시 견준다. 그 사이 다른 일을 골랐으면 나중 것만 보낸다. */
  async function compare() {
    const mine = ++turn;
    const { lead } = here;
    // 준비 명령이 바꾸고 있는 것은 이 작업이 바꾼 것이 아니다.
    const now = lead?.base && !lead.setup && ((here.isOver(lead) && lead.end) || await treesOf(lead.id, placesOf(lead), await env));
    const key = now ? JSON.stringify([lead!.base, now]) : "";
    if (mine !== turn) return;
    const had = JSON.stringify(lead && here.where(lead));
    here.contents = now || undefined;
    if (had !== JSON.stringify(lead && here.where(lead))) paint();
    if (key !== pair) {
      const found = now ? await changesOf(lead!.id, lead!.base!, now, await env) : null;
      if (mine !== turn) return;
      [compared, pair] = [found, key];
      for (const path of sheets.keys()) if (!compared?.sources.has(path)) sheets.delete(path);
    }
    tell();
    await changed();
    if (mine !== turn || !compared) return;
    void turnPage();
    const { changes, sources } = compared;
    const rest = changes.files.filter((file) => compares(file) && sheets.get(file.path) !== file.key && (!file.large || opened.has(file.path)));
    for (let i = 0; i < rest.length; i += ABREAST) {
      const read = await Promise.all(rest.slice(i, i + ABREAST).map(async (file) => sheetOf(file.path, sources.get(file.path)!)));
      if (mine !== turn) return;
      for (const sheet of read) {
        sheets.set(sheet.path, sheet.key);
        send({ sheet });
      }
    }
  }

  const keep = (to: string, all: boolean, done: (place: string) => string) => {
    const { lead } = here;
    return lead && given ? keepResults(here.title(lead), given.files, to, all).then((place) => reply(true, done(place)), fail) : undefined;
  };
  /** 이 일의 결과면 여기서 보이고, 이 일의 폴더에 있는 다른 것이면 앱 밖에서 연다. 글은 에이전트가 쓴 것이라 그 밖의 파일은 열지 않는다. */
  async function follow(href: string) {
    const { lead, at } = here;
    const own = (path: string) => (lead ? [path, ownPath(lead, path)] : [path]);
    const paths = pathsOf(href, lead ? placeOfWork(lead).cwd : at.cwd).flatMap(own);
    const found = lead && compared?.changes.files.find((file) => own(file.at).some((at) => paths.some((path) => samePath(path, at))));
    if (found) return send({ turn: found.path });
    const folders = [...here.folders, ...(lead ? placesOf(lead) : []), ...(lead?.context ? [lead.context.dir] : [])].map(physical);
    const place = paths.find((path) => existsSync(path) && folders.some((folder) => isInside(physical(path), folder)));
    if (!place) throw new Error(say("This link leads to nothing in this work's folders."));
    await openPlace(place, envNow());
  }
  const actions: Actions<ResultsCommands> = {
    unfold: ({ path }) => { opened.add(path); void compare(); },
    see: ({ path }) => { [seen, paged] = [path, ""]; void turnPage(); },
    keep: ({ to, all }) => { void keep(to, all, (place) => say("Saved to {place}.", { place: tilde(place) })); },
    view: ({ path }) => {
      const file = given?.files.find((file) => file.path === path);
      if (file && file.kind !== "code") openFile(file.at, envNow()).catch(fail);
    },
    follow: ({ file }) => { follow(file).catch(fail); },
    share: ({ project: id, all }) => {
      const to = here.projects.find((project) => project.id === id);
      if (to && here.lead && given) void keep(openContext(to), all, () => say("Added to {project}.", { project: to.name }))?.then(shared);
    },
  };

  return {
    actions, compare, tell,
    /** 지난 일의 코드를 새로 연 일의 것으로 보이지 않게 지운다. */
    clear() {
      turn++;
      [compared, pair, given, seen, paged] = [null, "", null, null, ""];
      here.contents = undefined;
      sheets.clear();
      opened.clear();
      send({ changes: null });
    },
    /** 화면의 말이 바뀌었다. 이미 보낸 것도 새 말로 다시 보낸다. */
    forget() {
      [pair, paged] = ["", ""];
      sheets.clear();
    },
    codeOf: (at: string) => compared?.changes.files.find((file) => file.at === at)?.path,
    /** 결과의 여러 곳에 단 말을 리드에게 할 말로. 화면의 경로는 저장소의 이름으로 시작할 수 있어, 리드가 도는 폴더에서 찾을 수 있는 경로로 바꾼다. */
    remarked: (lead: Lead, text: string, notes: Remark[]) => saidOf(text, notes.map((note) => {
      const at = compared?.changes.files.find((file) => file.path === note.path)?.at;
      return at ? { ...note, path: relative(placeOfWork(lead).cwd, at) } : note;
    })),
  };
}
