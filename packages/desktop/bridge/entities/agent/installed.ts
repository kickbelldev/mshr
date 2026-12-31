/** 이 컴퓨터에서 지금 쓸 수 있는 에이전트와, 고를 수 있는 모델. */
import { accessSync, constants } from "node:fs";
import { delimiter, join } from "node:path";
import type { Env } from "../../lib/env.js";
import { AGENTS, type AgentName, type Model } from "./agents.js";

/** 모델 목록을 다시 묻지 않는 동안. 지나면 묻는 동안에도 앞의 것을 그대로 쓴다. */
const MODELS_FOR = 10 * 60_000;

/** 에이전트에게 주는 환경. 앱을 다른 에이전트 안에서 열었어도 그 대화에 딸리지 않게 한다. */
export function envFor({ MSHR_ROOT: _, MSHR_SESSION: __, CLAUDECODE: ___, CLAUDE_CODE_ENTRYPOINT: ____, ...env }: Env): Env {
  return env;
}

export class Agents {
  /** 에이전트마다 물어 둔 모델. 묻는 데 몇 초가 들 수 있다. */
  private models = new Map<AgentName, { at: number; list: Promise<Model[]> }>();
  constructor(private env: Promise<Env>) {}

  /** 지금 쓸 수 있는 에이전트 */
  async list(): Promise<{ name: AgentName; ready: boolean; models: Model[] }[]> {
    const env = await this.env;
    const dirs = (env.PATH ?? "").split(delimiter);
    const ready = (name: string) => dirs.some((dir) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
    return Promise.all((Object.keys(AGENTS) as AgentName[]).map(async (name) => ({ name, ready: ready(name), models: ready(name) ? await this.modelsOf(name) : [] })));
  }

  private async modelsOf(name: AgentName): Promise<Model[]> {
    const env = envFor(await this.env);
    const known = this.models.get(name);
    if (known && Date.now() - known.at < MODELS_FOR) return known.list;
    const asked = { at: Date.now(), list: AGENTS[name].models(env) };
    if (!known) {
      this.models.set(name, asked);
      return asked.list;
    }
    known.at = asked.at;
    void asked.list.then(() => this.models.set(name, asked));
    return known.list;
  }
}
