import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 테스트용 임시 폴더, 물리 경로로 (macOS의 /var는 /private/var로 가는 링크다: msh는 물리 경로를 적는다). */
export const tempDir = (prefix: string): string => realpathSync(mkdtempSync(join(tmpdir(), prefix)));
