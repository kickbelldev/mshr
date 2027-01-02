import { here, moduleChecks, textFiles } from "../../lib/files.mjs";
const at = here(import.meta.url);
const names = ["cron", "csv", "duration", "patch", "range", "template"];

export default {
  title: "명세 6개를 모듈 6개로 만들기",
  kind: "code",
  shape: "서로 기대지 않는 일 여섯 개. 나눠서 함께 돌리기 좋다.",
  minutes: 45,
  request: `The folder specs/ holds six specifications. Write one module for each, src/<name>.mjs, that does exactly what its specification says, and a test file test/<name>.test.mjs for each that runs with "node --test". The modules don't depend on each other. Use plain Node.js 24 without packages, and don't change specs/. Before you finish, make sure that all tests pass and that every rule of each specification is covered.`,
  files: () => ({ "package.json": `{ "name": "toolbox", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n`, ...textFiles(`${at}specs`, "specs/") }),
  reference: () => textFiles(`${at}reference`, "src/"),
  grade: (dir) => moduleChecks(dir, `${at}checks.mjs`, Object.fromEntries(names.map((name) => [name, `src/${name}.mjs`]))),
};
