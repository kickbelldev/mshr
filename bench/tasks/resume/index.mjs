import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import sixModules from "../six-modules/index.mjs";

export default {
  ...sixModules,
  title: "끊긴 일을 새 대화에서 이어 하기",
  shape: "six-modules를 하다가 모듈 파일 세 개가 생겼을 때 갑자기 끊는다. 새 대화는 앞 대화를 모른다.",
  cut: (dir) => existsSync(join(dir, "src")) && readdirSync(join(dir, "src")).filter((f) => f.endsWith(".mjs")).length >= 3,
  resume: `${sixModules.request}\n\nAn earlier session was working on this and was cut off in the middle. Go on from what is there.`,
};
