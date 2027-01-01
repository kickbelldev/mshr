/** files.mjs의 moduleChecks가 띄운다: 검사 파일, 묶음, 모듈. 검사 하나가 끝날 때마다 한 줄씩 적는다. */
import { writeSync } from "node:fs";
import { pathToFileURL } from "node:url";

const [checks, group, file] = process.argv.slice(2);
const say = (name, error) => writeSync(1, `\n@check ${JSON.stringify({ name, ok: !error, ...(error ? { why: String(error.message ?? error).slice(0, 300) } : {}) })}\n`);
const { [group]: list } = await import(pathToFileURL(checks));
let made;
let broken;
try { made = await import(pathToFileURL(file)); } catch (error) { broken = error; }
for (const [name, test] of Object.entries(list)) {
  try {
    if (broken) throw broken;
    await test(made);
    say(name);
  } catch (error) { say(name, error ?? "failed"); }
}
process.exit(0);
