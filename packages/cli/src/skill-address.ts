import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { UsageError } from "./input.js";

/** 사용자가 적은, 스킬을 가져올 곳. */
type Place = { kind: "folder"; dir: string } | { kind: "git"; url: string; ref?: string; path: string; name: string };

/** 폴더는 ./, /, ~로 시작한다. 나머지는 GitHub의 owner/repo이거나 Git 주소다. */
export function parseSource(source: string): Place {
  if (/^(\.{0,2}\/|\.{1,2}$|~(\/|$))/.test(source)) return { kind: "folder", dir: resolve(source.replace(/^~/, homedir())) };
  const short = /^([\w.-]+)\/([\w.-]+)$/.exec(source);
  if (short) return { kind: "git", url: `https://github.com/${short[1]}/${short[2]}.git`, path: "", name: short[2]! };
  const page = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/#?]+)(?:\/([^#?]*))?)?\/?$/.exec(source);
  if (page) {
    const path = decodeURIComponent(page[4] ?? "").replace(/(^|\/)SKILL\.md$/, "").replace(/\/+$/, "");
    if (path.split("/").includes("..")) throw new UsageError(`not a folder in that repository: ${path}`);
    return { kind: "git", url: `https://github.com/${page[1]}/${page[2]}.git`, ...(page[3] ? { ref: decodeURIComponent(page[3]) } : {}), path, name: page[2]! };
  }
  if (/^https:\/\/[^/]*@/.test(source)) throw new UsageError("leave the user name and token out of the address (it is saved with the skill); Git uses your own sign-in");
  const git = /^((?:https|ssh):\/\/[^\s#]+|[\w.-]+@[\w.-]+:[^\s#]+)(?:#(\S+))?$/.exec(source);
  if (git) return { kind: "git", url: git[1]!, ...(git[2] ? { ref: git[2] } : {}), path: "", name: basename(git[1]!).replace(/\.git$/, "") };
  throw new UsageError(`cannot tell where to get skills from: ${source}. Use owner/repo, a GitHub or Git address (https or ssh), or a folder starting with ./, / or ~`);
}
