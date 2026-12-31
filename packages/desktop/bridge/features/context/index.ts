/** 프로젝트의 컨텍스트 폴더: 그 화면을 보이고 고치며, 보고 있는 일이 거기서 바꾼 것을 알린다. */
import { dirname } from "node:path";
import { listProjects, openContext, placeIn, removeFile, unappliedIn } from "@mshr/project";
import { failure, type Actions, type App, type Replied } from "../../app.js";
import { handedOf, leftBy, swapFile, type Handed } from "../../entities/context/span.js";
import { nameOf } from "../../entities/work/title.js";
import { kindOf } from "../../lib/kinds.js";
import { openFile, openIn } from "../../lib/openers.js";
import { drop, folderOf, foundIn, jot, noteOf, type Folder, type Found, type Jot, type Jotted, type Note } from "./project-page.js";

export type ContextOutput =
  /** 보고 있는 일이 컨텍스트에서 바꾼 파일. 쉬고 있을 때만 있다. */
  | { handed: Handed[] }
  /** 보고 있는 프로젝트의 컨텍스트 폴더. */
  | { folder: Folder }
  /** ahead: 이 글을 고친 일의 코드가 아직 사용자의 폴더에 없다. */
  | { note: Note & { ahead: boolean } }
  | { found: Found }
  | { jotted: Jotted }
  | Replied;
export interface ContextCommands {
  /** 프로젝트의 컨텍스트 폴더를 보거나(id), 그만 본다(null). path: 처음부터 볼 파일. */
  context: { id: string | null; path: string | null };
  /** 그 폴더의 파일 하나를 본다. 바뀌면 새로 보낸다. */
  note: { path: string };
  /** 그 폴더에서 찾는다. */
  hunt: { text: string };
  /** 노트를 쓰거나 고친다. 이름을 바꾸면 그리로 이어진 링크도 함께 바뀐다. */
  jot: Jot;
  /** 파일이나 폴더를 베껴 넣는다. under: 넣을 폴더. 비었으면 맨 위. */
  drop: { files: string[]; under: string };
  toss: { path: string };
  /** 그 폴더나 파일을 늘 여는 앱에서 연다. */
  outside: { path: string | null };
  /** 보고 있는 일이 컨텍스트에서 바꾼 파일을 되돌리거나, 되돌린 것을 다시 넣는다. */
  swap: { path: string };
}

/** 어느 일이 고쳤는지 찾아볼 최근 일의 수 */
const WORKS_SEEN = 30;

export function contextFeature({ here, env, envNow, send, sendNew, fail, forget }: App<ContextOutput> & { forget: (...kinds: string[]) => void }) {
  /** 보고 있는 프로젝트 화면. path: 거기서 보고 있는 파일. */
  let page: { id: string; dir: string; path: string | null } | undefined;
  const turnTo = (path: string) => {
    if (page) page.path = path;
    forget("note");
  };

  /** 앱 밖에서 고친 것도 보이게, 목록을 읽을 때마다 다시 읽는다. */
  async function read() {
    const now = page;
    if (!now) return;
    sendNew({ folder: folderOf(now.id, now.dir) });
    if (now.path === null) return;
    const path = now.path;
    const note = await noteOf(now.id, now.dir, path, async () => {
      const given = await env;
      const met = here.leads.filter(({ context }) => context?.project === now.id && context.end).slice(0, WORKS_SEEN);
      for (const lead of met) if (await leftBy(lead.context!, path, given)) return nameOf(lead, here.runOf(lead)?.title);
      return null;
    });
    if (note && page === now && now.path === path) sendNew({ note: { ...note, ahead: unappliedIn({ dir: dirname(now.dir) }, now.dir).some(({ files }) => files.some((file) => file.path === path)) } });
  }
  /** 폴더를 고치고, 안 되면 까닭을 알린다. */
  function change(work: (dir: string) => unknown) {
    const now = page;
    if (now) void (async () => work(now.dir))().catch(fail).then(read);
  }

  /** 쉬고 있는 일만 본다. 도는 동안의 것은 아직 넘겨받은 것이 아니다. */
  async function hand() {
    const { lead, map, records, viewed } = here;
    const wrote = () => (viewed ? records.all(map!.nodes, viewed) : new Set<string>());
    const files = lead?.context && here.isOver(lead) ? await handedOf(lead.context, wrote, await env).catch(() => []) : [];
    if (lead?.id === here.lead?.id) sendNew({ handed: files });
  }

  const actions: Actions<ContextCommands> = {
    context: ({ id, path }) => {
      const project = here.projects.find((project) => project.id === id) ?? listProjects().find((project) => project.id === id);
      page = project && { id: project.id, dir: openContext(project), path };
      forget("folder", "note");
      void read();
    },
    note: ({ path }) => { turnTo(path); void read(); },
    hunt: ({ text }) => { if (page) send({ found: foundIn(page.dir, text) }); },
    jot: (note) => change((dir) => {
      let jotted: Jotted;
      try {
        jotted = jot(dir, note);
      } catch (e) {
        jotted = { ok: false, note: failure(e) };
      }
      if (jotted.ok) turnTo(jotted.path);
      send({ jotted });
    }),
    drop: ({ files, under }) => change((dir) => {
      const path = drop(dir, files, under);
      if (path) turnTo(path);
    }),
    toss: ({ path }) => change((dir) => {
      removeFile(dir, path);
      if (page?.path === path) page.path = null;
    }),
    // 스크립트는 여는 것이 곧 실행일 수 있어, 들어 있는 폴더를 연다.
    outside: ({ path }) => change(async (dir) => (path === null || kindOf(path, true) === "code" ? openIn("folder", [path === null ? dir : dirname(placeIn(dir, path))], await env) : openFile(placeIn(dir, path), envNow()))),
    swap: ({ path }) => {
      const span = here.lead?.context;
      if (span) void env.then((given) => swapFile(span, path, given)).catch(fail).then(hand).then(read);
    },
  };
  return { actions, read, hand };
}
