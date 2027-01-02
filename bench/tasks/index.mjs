import contracts from "./contracts/index.mjs";
import feature from "./feature/index.mjs";
import oneBug from "./one-bug/index.mjs";
import sixModules from "./six-modules/index.mjs";

/** 작은 것부터. */
export const TASKS = { "one-bug": oneBug, contracts, feature, "six-modules": sixModules };
