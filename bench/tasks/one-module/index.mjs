import { here, moduleChecks, swap } from "../../lib/files.mjs";
import sixModules, { files as modules } from "../six-modules/index.mjs";
const at = here(import.meta.url);

const spec = swap(sixModules.files()["specs/duration.md"], [
  ["- Units must go from larger to smaller and each may appear only once. `30m1h` and `1h2h` are errors.", "- Units may come in any order, but each may appear only once: `30m1h` is ninety minutes, `1h2h` is an error."],
  ["- Units used: `d`, `h`, `m`, `s`, `ms`. Weeks are never used: 14 days is `14d`.", "- Units used: `w`, `d`, `h`, `m`, `s`, `ms`. 14 days is `2w`."],
]);

export default {
  title: "모듈 6개 중 하나만 다시 고치기",
  kind: "code",
  shape: "six-modules를 끝낸 폴더에서 이어 한다. 명세 하나가 바뀌고 나머지 다섯은 그대로다.",
  after: "six-modules",
  minutes: 30,
  request: `The specification specs/duration.md has changed; "git diff specs" shows what is different. Bring src/duration.mjs and its tests in line with it. The other modules stay as they are. Don't change specs/. Before you finish, make sure that all tests pass.`,
  files: () => ({ "specs/duration.md": spec }),
  reference: () => ({ "src/duration.mjs": swap(sixModules.reference()["src/duration.mjs"], [
    ["let last = -1;", "const seen = new Set();"],
    ["if (at <= last) throw bad();\n    last = at;", "if (seen.has(at)) throw bad();\n    seen.add(at);"],
    ['const units = ["d", "h",', 'const units = ["w", "d", "h",'],
  ]) }),
  grade: (dir) => moduleChecks(dir, `${at}checks.mjs`, modules),
};
