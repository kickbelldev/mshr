import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { parse } from "yaml";
import { inputPaths } from "./hash.js";

/**
 * 이 저장소를 검사하는 mshr.yaml의 inputs에 packages/의 파일이 빠지지 않았는지 본다.
 * 빠지면 그 파일만 고쳤을 때 msh run이 지난 결과를 다시 써서, 검사하지 않고도 통과한 것으로 나온다.
 * 실패하면 mshr.yaml의 그 노드에 파일을 더한다. 노드가 정말 읽지 않는 파일일 때만 아래 목록에 더한다.
 */
const root = fileURLToPath(new URL("../../../", import.meta.url));
const { nodes } = parse(readFileSync(join(root, "mshr.yaml"), "utf8")) as { nodes: Record<string, { inputs: string[] }> };
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "packages"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);

const DOCS = /\.md$|\/LICENSE$/;
/** 앱의 설치 파일을 만들 때만 쓴다. */
const APP_BUNDLE = /^packages\/desktop\/(bundle-app\.mjs|node-runtime\.mjs|about\.\w+|icon\.png)$/;
const RUST = /^packages\/desktop\/(src\/|Cargo\.)/;
/** 묶인 패키지의 라이선스를 모으는 것과 그 테스트. */
const NOTICES = /^packages\/desktop\/notices\./;

it.each([
  ["build", [DOCS, APP_BUNDLE, RUST, NOTICES]],
  ["typecheck", [DOCS, APP_BUNDLE, RUST, NOTICES]],
  // 빌드 스크립트가 바뀌면 빌드 결과를 거쳐 다시 돈다.
  ["test", [DOCS, APP_BUNDLE, /\/Cargo\.\w+$/, /\/build-\w+\.mjs$/]],
  ["desktop", [/^(?!packages\/desktop\/(src\/|Cargo\.)|packages\/\w+\/words\/|.*\.fixture\.json$)/]],
])("mshr.yaml reruns %s when a file it reads changes", (id, unread) => {
  const inputs = new Set(inputPaths(root, nodes[id]!.inputs));
  expect(files.filter((file) => !inputs.has(file) && !unread.some((pattern) => pattern.test(file)))).toEqual([]);
});
