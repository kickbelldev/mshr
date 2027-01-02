import { here, moduleChecks, textFiles } from "../../lib/files.mjs";
const at = here(import.meta.url);
const cli = "src/cli.mjs";

export default {
  title: "있는 프로그램에 할인과 반품 넣기",
  kind: "code",
  shape: "한 규칙이 계산, 저장, 명령, 청구서, 보고서에 모두 걸린 일. 나누면 서로 맞춰야 한다.",
  minutes: 45,
  request: `REQUEST.md describes a change to this small program. Make the change completely, in the style of the code that is there, and add tests for it in test/. Don't change REQUEST.md, and don't use packages. Before you finish, make sure that "node --test" passes and that everything in REQUEST.md is covered.`,
  files: () => textFiles(`${at}start`),
  reference: () => textFiles(`${at}reference`),
  grade: (dir) => moduleChecks(dir, `${at}checks.mjs`, { before: cli, pricing: "src/pricing.mjs", discounts: cli, returns: cli, reports: cli, files: cli }),
};
