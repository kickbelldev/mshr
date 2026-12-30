import { homedir } from "node:os";
import { join } from "node:path";

/** 프로젝트가 아니라 사용자에게 속한 상태의 폴더. MSHR_STATE_DIR > $XDG_STATE_HOME/mshr > ~/.local/state/mshr */
export const stateHome = (): string =>
  process.env.MSHR_STATE_DIR || join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "mshr");
