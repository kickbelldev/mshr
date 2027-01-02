/**
 * 고르기만 보는 일들(bench.mjs choose). wants: 나눠서 하면 이로운 일이면 "graph", 아니면 "alone".
 * 시간을 잰 과제(tasks/)의 답은 재서 안 것이고, 여기서 더한 것은 같은 잣대로 미리 정한 것이다.
 * 더한 까닭: 설명을 한 과제의 말투에 맞추지 않게, 같은 일을 다르게 부탁한 것과 파일은 많지만 작은 일을 함께 본다.
 */
import { TASKS } from "./tasks/index.mjs";

const { "six-modules": six, feature, contracts, legacy, "one-bug": oneBug } = TASKS;

export const CHOICES = {
  "six-modules": { wants: "graph", request: six.request, files: six.files },
  "specs-ko": { wants: "graph", request: "specs/에 있는 명세대로 src/에 모듈을 전부 만들어 줘. 테스트도 같이 만들고, 다 통과하는지 확인해 줘.", files: six.files },
  guides: { wants: "graph", request: "We hand specs/ to people who don't program. For each specification write a guide, guides/<name>.md, of two or three pages: what it is for, every rule explained in plain words with a worked example, and the mistakes people are likely to make. Check every example against the specification before you finish.", files: six.files },
  contracts: { wants: "alone", request: contracts.request, files: contracts.files },
  feature: { wants: "alone", request: feature.request, files: feature.files },
  legacy: { wants: "alone", request: legacy.request, files: legacy.files },
  "one-bug": { wants: "alone", request: oneBug.request, files: oneBug.files },
  comments: { wants: "alone", request: "Add a one-line JSDoc comment to every exported function in src/. Don't change anything else.", files: feature.files },
  question: { wants: "alone", request: "What does this program do, and which file decides the prices?", files: feature.files },
};
