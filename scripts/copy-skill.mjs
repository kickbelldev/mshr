// 배포할 CLI의 skill/에 저장소의 스킬과 각 부록을 복사한다.
import { cpSync, rmSync } from "node:fs";
const root = new URL("../", import.meta.url);
const dest = new URL("packages/cli/skill/", root);
rmSync(dest, { recursive: true, force: true });
cpSync(new URL("skills/", root), dest, { recursive: true });
