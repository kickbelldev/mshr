// @mshr/cli 패키지에 에이전트용 사용법(SKILL.md)을 넣는다. 원본은 skills/mshr/SKILL.md 하나.
import { copyFileSync, mkdirSync } from "node:fs";
const root = new URL("../", import.meta.url);
const dest = new URL("packages/cli/skill/", root);
mkdirSync(dest, { recursive: true });
copyFileSync(new URL("skills/mshr/SKILL.md", root), new URL("SKILL.md", dest));
