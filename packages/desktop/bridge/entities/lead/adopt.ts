/** 앱의 첫 버전이 남긴 것을 옮긴다. */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { saveWork } from "@mshr/project";
import { eventsOf, saveLead, type LeadFile } from "./lead-file.js";

/** 앱의 첫 버전이 desktop/에 따로 두던 요청을 작업으로 옮긴다. 지도는 저장소의 .mshr/graphs/에 그대로 두고 가리킨다. */
export function adoptFirst(dir: string): void {
  for (const file of readdirSync(dir)) {
    const [, name, id] = /^(ask-(\d{14}-[0-9a-f]{4}))\.json$/.exec(file) ?? [];
    if (!name || !id) continue;
    try {
      const { cwd, text, at, base, end, ...lead } = JSON.parse(readFileSync(join(dir, file), "utf8")) as Omit<LeadFile, "base" | "end"> & { cwd: string; text: string; at: number; base?: string; end?: string };
      const trees = (tree?: string) => (tree ? { [cwd]: tree } : undefined);
      const work = saveWork({ id, folders: [cwd], text, at, graph: { root: cwd, name } });
      // 아직 도는 에이전트가 쓰고 있어도 이름만 바뀌므로 이어서 찍힌다.
      const log = join(dir, `${name}.jsonl`);
      if (existsSync(log)) renameSync(log, eventsOf(id));
      saveLead({ ...work, ...lead, base: trees(base), end: trees(end) });
    } catch {
      continue; // 읽지 못한 것은 그대로 둔다.
    }
    rmSync(join(dir, file));
  }
}
