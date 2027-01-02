import { here, moduleChecks, swap } from "../../lib/files.mjs";
import feature from "../feature/index.mjs";
const at = here(import.meta.url);
const cli = "src/cli.mjs";

const request = swap(feature.files()["REQUEST.md"], [
  ["- A coupon that is larger than what the lines cost after their own discounts is refused", "- A coupon doesn't apply to lines that have a discount of their own. One that is larger than what the other lines cost together is refused"],
  ["- The coupon is shared among the lines in proportion to their net amounts after line discounts. Give each line", "- The coupon is shared among the lines without a discount of their own, in proportion to their net amounts. A line with its own discount gets no share. Give each of these lines"],
]);

export default {
  title: "끝낸 기능의 규칙 하나 바꾸기",
  kind: "code",
  shape: "feature를 끝낸 폴더에서 이어 한다. 계산 한 곳과 그것을 보는 테스트만 바뀐다.",
  after: "feature",
  minutes: 30,
  request: `A rule in section 2 of REQUEST.md has changed: a coupon no longer applies to lines that have a discount of their own. REQUEST.md already says so, and "git diff REQUEST.md" shows what is different. Change the program and its tests to match, and leave everything else as it is. Before you finish, make sure that "node --test" passes.`,
  files: () => ({ "REQUEST.md": request }),
  reference: () => ({ "src/pricing.mjs": swap(feature.reference()["src/pricing.mjs"], [["priced.map((line) => line.net));", "priced.map((line, i) => (order.lines[i].discount ? 0 : line.net)));"]]) }),
  grade: (dir) => moduleChecks(dir, `${at}checks.mjs`, { before: cli, pricing: "src/pricing.mjs", discounts: cli, returns: cli, reports: cli, files: cli }),
};
