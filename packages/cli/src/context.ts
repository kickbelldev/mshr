import { graphName, graphRoot, mshCommand } from "@mshr/core";
import { backlinksOf, badName, briefOf, filesIn, finder, isNote, nameOf, openContext, projectHere, renameFile, targetsOf, textIn, workIdOf } from "@mshr/project";
import { extname, posix } from "node:path";
import { UsageError } from "./input.js";

/**
 * msh context: 이 폴더가 속한 프로젝트의 컨텍스트(@mshr/project의 context.ts).
 * 읽고 쓰는 것은 파일을 그대로 다루면 되므로, 파일만 보아서는 알기 어려운 것만 여기에 둔다: 어디에 있는지, 무엇이 이어져 있는지, 링크까지 고치는 이름 바꾸기.
 */
type Out = (text: string, data: unknown) => void;

/** 목록에 다 적는 파일 수. 더 많으면 폴더에서 찾게 한다. */
const LISTED = 200;

export function contextCommand(rest: string[], out: Out): number {
  const [action, ...args] = rest;
  const graph = graphName();
  const root = graphRoot(process.cwd(), graph) ?? process.cwd();
  const project = projectHere(root, graph);
  if (!project) {
    const none = "this folder is not in a project of the mshr app, so it has no shared context";
    if (action !== undefined) throw new UsageError(none);
    // 리드는 계획하기 전에 늘 묻는다. 없는 것이 보통이므로 실패가 아니다: 함께 부른 다음 명령이 끊기지 않게 한다.
    out(`${none}. Go on without it.`, { project: null });
    return 0;
  }
  const dir = openContext(project);
  const paths = filesIn(dir).map((file) => file.path);
  const found = (name: string) => {
    const path = finder(paths)(name);
    if (!path) throw new UsageError(`no file "${name}" in ${dir}`);
    return path;
  };
  if (action === undefined) {
    const more = paths.length - LISTED;
    out([...briefOf(project, workIdOf(graph)), "", ...(paths.length ? ["Files in it:", ...paths.slice(0, LISTED).map((path) => `- ${path}`), ...(more > 0 ? [`(and ${more} more)`] : [])] : ["It is empty."])].join("\n"), { project: { id: project.id, name: project.name }, dir, files: paths });
    return 0;
  }
  if (action === "links" && args.length === 1) {
    const path = found(args[0]!);
    const links = isNote(path) ? targetsOf(dir, textIn(dir, path) ?? "") : [];
    const from = backlinksOf(dir, path);
    out([
      `${path}`,
      ...(links.length ? ["links to:", ...links.map((link) => `- ${link.path ?? `${link.target} (not written yet)`}`)] : []),
      ...(from.length ? ["linked from:", ...from.map((one) => `- ${one.path}: ${one.line}`)] : ["nothing links to it"]),
    ].join("\n"), { path, links, from });
    return 0;
  }
  if (action === "rename" && args.length === 2) {
    const from = found(args[0]!);
    // 폴더까지 적지 않았으면 있던 폴더에서, 끝을 적지 않았으면 있던 것 그대로.
    const given = args[1]!;
    const named = extname(given) === extname(from) ? given : given + extname(from);
    const to = given.includes("/") ? named : posix.join(posix.dirname(from), named);
    const bad = badName(posix.basename(to));
    if (bad) throw new UsageError(bad);
    let links: number;
    try {
      links = renameFile(dir, from, to);
    } catch (e) {
      throw new UsageError((e as Error).message);
    }
    out(`renamed ${from} to ${to}${links ? `, and changed ${links} link${links > 1 ? "s" : ""} to it` : ""}`, { ok: true, from, to, name: nameOf(to), links });
    return 0;
  }
  throw new UsageError(`usage: ${mshCommand("context")} | links <name> | rename <name> <new name>`);
}
