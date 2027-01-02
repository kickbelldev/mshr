import contracts from "./contracts/index.mjs";
import couponChange from "./coupon-change/index.mjs";
import feature from "./feature/index.mjs";
import legacy from "./legacy/index.mjs";
import oneBug from "./one-bug/index.mjs";
import oneModule from "./one-module/index.mjs";
import resume from "./resume/index.mjs";
import sixModules from "./six-modules/index.mjs";

/** 작은 것부터. 이어지는 일(after)은 앞 일 뒤에. */
export const TASKS = { "one-bug": oneBug, contracts, feature, "coupon-change": couponChange, "six-modules": sixModules, "one-module": oneModule, resume, legacy };
