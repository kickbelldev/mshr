/** 스킬: 이 컴퓨터에 있는 것을 보이고, 만들고, 모으고, 프로젝트에 넣는다. */
import { failure, type Actions, type App } from "../../app.js";
import { isDraftOf } from "../../entities/work/drafts.js";
import { Skills, type Gathering, type Reading, type Shelf } from "./skills.js";

export type SkillsOutput =
  | { reading: Reading }
  | { gathering: Gathering }
  /** 스킬 폴더를 바꾸는 일이 끝났다. what: 무엇을 하던 것인가. */
  | { shelved: { what: "gather" | "write" | "amend" | "scrap" | "save" | "read" | "discard"; ok: boolean; note: string } };
type What = Extract<SkillsOutput, { shelved: unknown }>["shelved"]["what"];
export interface SkillsCommands {
  /** 스킬이나 초안의 글을 읽는다. */
  read: { key: string };
  /** 모으면 무엇이 바뀌는지 본다. gather는 마지막으로 본 대로 한다. */
  look: { items: Parameters<Skills["look"]>[0] };
  gather: object;
  write: { home: string; name: string; about: string; text: string };
  amend: { key: string; about: string; text: string };
  scrap: { key: string };
  save: { key: string; home: string };
  discard: { key: string };
  /** 다른 자리의 스킬을 프로젝트에 넣거나 뺀다. */
  pick: { project: string; name: string; on: boolean };
}

export function skillsFeature({ here, send, list }: App<SkillsOutput>) {
  const skills = new Skills();
  /** 스킬을 바꾸고, 바뀐 목록을 먼저 보낸 뒤 끝났다고 알린다. */
  function shelve(what: What, work: () => string | void) {
    let done: { ok: boolean; note: string };
    try {
      done = { ok: true, note: work() ?? "" };
    } catch (e) {
      done = { ok: false, note: failure(e) };
    }
    void list().catch(() => {}).then(() => send({ shelved: { what, ...done } }));
  }

  const actions: Actions<SkillsCommands> = {
    read: ({ key }) => {
      try {
        send({ reading: skills.open(key) });
      } catch (e) {
        send({ shelved: { what: "read", ok: false, note: failure(e) } });
      }
    },
    look: ({ items }) => send({ gathering: skills.look(items) }),
    gather: () => shelve("gather", () => skills.gather()),
    write: ({ home, name, about, text }) => shelve("write", () => skills.write(home, { name, about, text })),
    amend: ({ key, about, text }) => shelve("amend", () => skills.amend(key, { about, text })),
    scrap: ({ key }) => shelve("scrap", () => skills.scrap(key)),
    save: ({ key, home }) => shelve("save", () => skills.save(key, home)),
    discard: ({ key }) => shelve("discard", () => skills.discard(key)),
    pick: ({ project, name, on }) => { skills.pick(project, name, on); void list(); },
  };
  return {
    actions,
    /** 이 폴더들에서 쓸 수 있는 스킬. 아직 쓰는 중인 초안은 다 쓴 뒤에 보인다. */
    shelf(folders: string[]): Shelf {
      const shelf = skills.shelf(folders);
      here.drafts = shelf.drafts = shelf.drafts.filter((draft) => !here.leads.some((lead) => isDraftOf(lead, draft) && lead.state === "working"));
      return shelf;
    },
  };
}
