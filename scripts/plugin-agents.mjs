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

/**
 * 기본 플러그인 폴더(plugin/)에서 다른 클라이언트용 플러그인 폴더로 그대로 복사하는 생성물 (폴더 기준 경로).
 * 설치하면 폴더만 복사되므로 각 폴더가 msh와 그 고지, Node.js 안내, 아이콘을 따로 담아야 한다. 각 플러그인의 skills/는 저장소의 skills/에서 생성한다.
 */
export const MIRRORED = ["lib/msh.mjs", "lib/THIRD-PARTY-NOTICES.txt", "bin/msh", "lib/old-node.cjs", "assets/icon.png"];
