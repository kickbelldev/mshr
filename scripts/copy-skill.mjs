// @mshr/cli 패키지에 에이전트용 사용법(SKILL.md와 references/)을 넣는다. 원본은 skills/mshr/.
import { cpSync, rmSync } from "node:fs";
const root = new URL("../", import.meta.url);
const dest = new URL("packages/cli/skill/", root);
rmSync(dest, { recursive: true, force: true });
cpSync(new URL("skills/mshr/", root), dest, { recursive: true });
