// plugin/agents/는 번들러가 소유하는 생성 폴더다: 출력이 몇 개든(0개여도) 통째로 지우고 커넥터 정의로 다시 만든다.
// 출력 목록에서 지울 폴더를 고르면, 마지막 정의를 뺐을 때 옛 파일이 남아 다시 배포된다.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";

/** dir: plugin/agents/ (URL 또는 경로). files: 파일 이름 → 내용. */
export function writePluginAgents(dir, files) {
  const base = dir instanceof URL ? dir : new URL(`file://${dir.endsWith("/") ? dir : `${dir}/`}`);
  rmSync(base, { recursive: true, force: true });
  const entries = Object.entries(files);
  if (entries.length === 0) return;
  mkdirSync(base);
  for (const [name, content] of entries) writeFileSync(new URL(name, base), content);
}
