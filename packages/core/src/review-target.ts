import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { sha256, sha256File } from "./file-chunks.js";

// Use the index for clean files. Only open files whose working copy Git considers changed.
const scope = ["--", ".", ":(exclude).mshr"];
const gitOptions = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
  "-c", "core.trustctime=true", "-c", "core.checkStat=default", "-c", "core.fileMode=true"];

/** Stable identity of the shared Git target. If we cannot account for it, require a fresh review. */
export function reviewTarget(root: string, subject: string): string | null {
  const git = (...args: string[]) => execFileSync("git", [...gitOptions, ...args], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024,
  });
  try {
    const top = realpathSync(root);
    if (git("rev-parse", "--show-toplevel").toString().trimEnd() !== top) return null;
    const head = git("rev-parse", "--verify", "HEAD").toString().trim();
    const index = git("ls-files", "-v", "--stage", "-z", ...scope);
    const decode = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    // Reject assume-unchanged, sparse, conflict and submodule entries. Their visible changes
    // cannot be inferred from ordinary stage-zero file or symlink entries.
    for (const record of decode.decode(index).split("\0")) {
      if (record && !/^H (?:100644|100755|120000) [0-9a-f]+ 0\t/.test(record)) return null;
    }
    // Intent-to-add and staged empty files have the same index blob but different staged changes.
    const staged = git("diff", "--cached", "--raw", "--ita-invisible-in-index", "--no-renames", "-z", head, ...scope);
    const hash = createHash("sha256").update(JSON.stringify([subject, head, sha256(index), sha256(staged)]));
    const dirty = git("ls-files", "--modified", "--others", "--exclude-standard", "-z", ...scope);
    for (const name of decode.decode(dirty).split("\0")) {
      if (!name) continue;
      const path = join(top, name);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      hash.update(name).update("\0");
      if (!stat) {
        hash.update("deleted\0");
        continue;
      }
      if (realpathSync(dirname(path)) !== dirname(path)) return null;
      if (stat.isSymbolicLink()) hash.update("link " + sha256(readlinkSync(path, { encoding: "buffer" })));
      else if (stat.isFile()) hash.update((stat.mode & 0o111 ? "exec " : "file ") + sha256File(path));
      else return null;
      hash.update("\0");
    }
    return hash.digest("hex");
  } catch {
    // Unborn HEAD, unsupported names, a listing over the limit, or a file lost mid-read.
    return null;
  }
}

/** 커밋하지 않은 파일과, since 뒤에 커밋한 파일 (root 기준 경로, 지운 것 포함). Git으로 알 수 없으면 undefined. */
export function changedPaths(root: string, since?: string): string[] | undefined {
  const git = (...args: string[]) => execFileSync("git", [...gitOptions, ...args], {
    cwd: root, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 32 * 1024 * 1024, encoding: "utf8",
  }).split("\0").map((name) => name.replace(/^\n/, "")).filter(Boolean);
  try {
    return [...new Set([
      ...git("diff", "--name-only", "--relative", "--no-renames", "-z", "HEAD", ...scope),
      ...git("ls-files", "--others", "--exclude-standard", "-z", ...scope),
      ...(since ? git("log", `--since=${since}`, "--format=", "--name-only", "--relative", "--no-renames", "-z", "HEAD", ...scope) : []),
    ])].sort();
  } catch {
    return undefined;
  }
}
