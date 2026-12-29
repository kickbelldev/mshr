/**
 * 스킬 화면. 무엇이 들어 있는지 읽고 가져오는 일은 앱이 싣고 있는 msh의 `msh skills add`가 하고(먼저 보고, 본 그대로만 저장한다),
 * 여기서는 그 결과를 화면에 보일 글로 바꾼다. 저장소를 받는 동안 화면이 멈추지 않게 따로 띄운다.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { acceptCode, listSkills, removeSkill, stateHome } from "@mshr/core";
import { parseSource } from "../../cli/src/skill-address.js";
import type { FoundSkill, SourceContents } from "../../cli/src/skill-source.js";

/** 보관함에 있는 스킬 */
export interface Kept { name: string; about: string; from: string }
/** 이 컴퓨터에서 바로 볼 수 있는 곳 */
export interface Nearby { source: string; label: string }

interface Item {
  name: string;
  about: string;
  /** 파일 수와 크기, 에이전트가 실행할 수 있는 파일 */
  facts: string;
  /** 사용자가 알고 정해야 할 것 */
  notes: string[];
  /** 이미 똑같은 것이 있다. */
  same: boolean;
  /** SKILL.md 그대로. 꾸며서 보이면 숨은 주석처럼 에이전트만 읽는 글이 가려진다. */
  text: string;
  /** 파일을 모두 볼 수 있는 웹 주소 */
  link: string | null;
}

/** 가져올 곳을 본 결과. */
export interface Found { source: string; from: string; items: Item[]; left: string[] }

const MAX_TEXT = 40_000;
const fromOf = ({ source, commit }: { source: string; commit?: string }) => `${source.replace(homedir(), "~")}${commit ? ` @ ${commit.slice(0, 7)}` : ""}`;
const size = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** 본 그 커밋의 GitHub 화면. */
function linkOf(source: string, commit: string | undefined, path: string): string | null {
  const place = parseSource(source);
  const repo = place.kind === "git" && /^https:\/\/github\.com\/[^/]+\/[^/]+?(?=\.git$|$)/.exec(place.url)?.[0];
  if (!repo || !commit || place.kind !== "git") return null;
  return [repo, "tree", commit, ...[place.path, path].flatMap((p) => p.split("/")).filter(Boolean).map(encodeURIComponent)].join("/");
}

const many = (names: string[], max = 4) => (names.length > max ? `${names.slice(0, max).join(", ")} and ${names.length - max} more` : names.join(", "));

function itemOf(s: FoundSkill, { source, commit }: SourceContents): Item {
  const { replaces } = s;
  return {
    name: s.name,
    about: s.description,
    facts: `${s.files.length} file${s.files.length > 1 ? "s" : ""}, ${size(s.bytes)}. ${s.scripts.length ? `An agent could run ${many(s.scripts)}` : "No scripts"}`,
    notes: [
      ...s.notes.map((note) => note[0]!.toUpperCase() + note.slice(1)),
      ...(replaces && !replaces.same ? [`Replaces the one from ${fromOf(replaces)}. Changed: ${many(replaces.changed, 8) || "file permissions"}`] : []),
    ],
    same: !!replaces?.same,
    text: s.text.length > MAX_TEXT ? `${s.text.slice(0, MAX_TEXT)}\n\n(${s.text.length - MAX_TEXT} more characters are not shown here)` : s.text.trimEnd(),
    link: linkOf(source, commit, s.path),
  };
}

export function foundOf(contents: SourceContents): Found {
  return {
    source: contents.source,
    from: fromOf(contents),
    items: contents.skills.map((s) => itemOf(s, contents)),
    left: [
      ...contents.leftOut.map((p) => `${p.plugin} also has ${p.parts.join(", ")}. mshr brings in skills only.`),
      ...contents.unusable.map((u) => `Cannot add ${u.path}: ${u.reason}`),
    ],
  };
}

export class Skills {
  /** 지금 화면에 보이는 것. 가져올 때 사용자가 본 내용의 표시를 여기서 만든다. */
  private seen?: { source: string; contents: SourceContents };
  private turn = 0;
  constructor(private msh: string, private env: Promise<NodeJS.ProcessEnv>) {}

  private async run<T>(...args: string[]): Promise<T> {
    // 비공개 저장소는 사용자의 셸에 있는 Git 설정으로 받는다. 보관함은 앱이 읽는 것과 같은 곳이다.
    const env = { ...(await this.env), MSHR_STATE_DIR: stateHome() };
    return new Promise((done, fail) => {
      execFile(process.execPath, [this.msh, "skills", ...args, "--json"], { env, cwd: homedir(), maxBuffer: 256 << 20 }, (error, out, err) => {
        if (!error) return done(JSON.parse(out) as T);
        fail(new Error(err.trim().replace(/^(msh|error): /, "") || error.message));
      });
    });
  }

  /** 그사이 다른 곳을 보기 시작했거나 그만뒀으면 undefined. */
  async look(source: string | null): Promise<Found | undefined> {
    const turn = ++this.turn;
    this.seen = undefined;
    if (source === null) return undefined;
    try {
      const contents = await this.run<SourceContents>("add", source);
      if (turn !== this.turn) return undefined;
      this.seen = { source, contents };
      return foundOf(contents);
    } catch (error) {
      if (turn !== this.turn) return undefined;
      throw error;
    }
  }

  async add(names: string[]): Promise<void> {
    if (!this.seen) throw new Error("Look at it again first.");
    const { source, contents } = this.seen;
    const chosen = contents.skills.filter((s) => names.includes(s.name));
    if (chosen.length === 0) throw new Error("Choose a skill first.");
    await this.run("add", source, "--only", chosen.map((s) => s.name).join(","), "--accept", acceptCode(chosen));
    this.seen = undefined;
  }

  remove = (name: string): void => void removeSkill(name);

  kept = (): Kept[] => listSkills().map((s) => ({ name: s.name, about: s.description, from: fromOf(s) }));

  /** 앱마다 스킬을 두는 폴더 가운데 있는 것. */
  nearby = (): Nearby[] =>
    [".claude", ".codex", ".agents"].flatMap((folder) => {
      const source = join(homedir(), folder, "skills");
      return existsSync(source) ? [{ source, label: `~/${folder}/skills` }] : [];
    });
}
