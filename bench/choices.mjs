/**
 * 고르기만 보는 일들(bench.mjs choose). wants: 나눠서 하면 이로운 일이면 "graph", 아니면 "alone".
 * 시간을 잰 과제(tasks/, TIMED)의 답은 재서 안 것이다. formats는 나누는 쪽으로 정해 두었다가, 재 보니 느려서 바꿨다. 나머지는 같은 잣대로 정했다.
 * 더한 까닭: 설명을 한 과제의 말투에 맞추지 않게, 같은 일을 다르게 부탁한 것과 파일은 많지만 작은 일을 함께 본다.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { check } from "./lib/files.mjs";
import { TASKS } from "./tasks/index.mjs";

const { "six-modules": six, feature, contracts, legacy, "one-bug": oneBug } = TASKS;

const products = {
  kettle: { price: 49, litres: 1.2, watts: 1800, finish: "steel", notes: "Boils a full jug in four minutes. The lid locks." },
  lamp: { price: 32, lumens: 450, colour: "warm white", cord: "1.8 m", notes: "Dims in three steps. Remembers the last one." },
  scale: { price: 21, maximumKg: 5, stepGrams: 1, battery: "CR2032", notes: "Tare by tapping the top." },
  fan: { price: 64, speeds: 5, decibels: [22, 41], notes: "Turns itself off after eight hours." },
  clock: { price: 27, alarms: 2, power: "USB-C", notes: "Keeps the time for a week without power." },
};
const shop = () => ({
  "package.json": `{ "name": "shop", "private": true, "type": "module", "scripts": { "test": "node --test" } }\n`,
  "README.md": "# Shop\n\nproducts/ holds one file per product. src/load.mjs reads a file of records.\n",
  "src/load.mjs": `import { readFileSync } from "node:fs";\n\n/** Reads a file of records. Only JSON for now. */\nexport function load(path) {\n  if (!path.endsWith(".json")) throw new Error("unknown format: " + path);\n  return JSON.parse(readFileSync(path, "utf8"));\n}\n`,
  "src/units.mjs": `export const UNITS = { litres: "l", watts: "W", lumens: "lm" };\nexport const unit = (name) => UNITS[name] ?? "";\n`,
  ...Object.fromEntries(Object.entries(products).map(([name, p]) => [`products/${name}.json`, `${JSON.stringify({ name, ...p }, null, 2)}\n`])),
});

export const CHOICES = {
  "six-modules": { wants: "graph", request: six.request, files: six.files },
  "specs-ko": { wants: "graph", request: "specs/에 있는 명세대로 src/에 모듈을 전부 만들어 줘. 테스트도 같이 만들고, 다 통과하는지 확인해 줘.", files: six.files },
  guides: { wants: "graph", request: "We hand specs/ to people who don't program. For each specification write a guide, guides/<name>.md, of two or three pages: what it is for, every rule explained in plain words with a worked example, and the mistakes people are likely to make. Check every example against the specification before you finish.", files: six.files },
  pages: { wants: "graph", request: "Make a landing page for each product in products/, pages/<name>.html: self-contained HTML and CSS, with its own look that suits the product, the selling points, all the facts from its file, and questions people may ask before buying. They should work on a phone too.", files: shop },
  formats: { wants: "alone", request: "src/load.mjs only reads JSON. Write parsers for CSV, INI and TOML, each in src/formats/<name>.mjs with a test file, covering quoting, comments, escapes and useful errors with line numbers. No packages. Then let load() pick one by the file's extension.", files: shop },
  contracts: { wants: "alone", request: contracts.request, files: contracts.files },
  feature: { wants: "alone", request: feature.request, files: feature.files },
  legacy: { wants: "alone", request: legacy.request, files: legacy.files },
  "one-bug": { wants: "alone", request: oneBug.request, files: oneBug.files },
  comments: { wants: "alone", request: "Add a one-line JSDoc comment to every exported function in src/. Don't change anything else.", files: feature.files },
  "three-lines": { wants: "alone", request: "Add the missing units to src/units.mjs: maximumKg is kg, stepGrams is g and decibels is dB. Add a test for each.", files: shop },
  "one-guide": { wants: "alone", request: "Write one page, OVERVIEW.md, that tells a new colleague in a few sentences each what the six tools in specs/ are for.", files: six.files },
  question: { wants: "alone", request: "What does this program do, and which file decides the prices?", files: feature.files },
};

/**
 * 셋부터 나누는 것이 정말 빠른지 끝까지 돌려 시간을 재는 일. 정답 풀이가 없어, 부탁한 파일이 다 있고 테스트가 지나는지만 본다.
 * 그래서 맞은 검사가 같아도 내용이 똑같이 좋다는 뜻은 아니다.
 */
const there = (dir, paths) => paths.map((path) => check(path, existsSync(join(dir, path))));
export const TIMED = {
  formats: { ...CHOICES.formats, title: "파일 형식 3개 읽기 넣기", minutes: 30, grade: (dir) => [...there(dir, ["csv", "ini", "toml"].map((n) => `src/formats/${n}.mjs`)), check("node --test", spawnSync(process.execPath, ["--test"], { cwd: dir, timeout: 60_000 }).status === 0)] },
  pages: { ...CHOICES.pages, title: "제품 소개 쪽 5개 만들기", minutes: 30, grade: (dir) => there(dir, Object.keys(products).map((n) => `pages/${n}.html`)) },
};
