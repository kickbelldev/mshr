/** 연결된 서비스: 에이전트마다 이어 둔 것을 보이고, 로그인이 필요한 것에 로그인한다. */
import { providerOf } from "../../../../ui/app/providers.js";
import type { Actions, App } from "../../app.js";
import type { Seen } from "../../entities/agent/services.js";
import type { AgentName } from "../../entities/agent/agents.js";
import { serviceName } from "../../entities/agent/tool-name.js";
import { say } from "../../lib/words.js";

/** note: 이름 옆에 적을 것 */
export interface Row { id: string; name: string; state: Seen["state"]; note: string }
/** 깔린 에이전트 하나. rows가 null이면 note가 까닭을 말한다. */
export interface Group { agent: AgentName; label: string; logo: string; asking: boolean; rows: Row[] | null; note: string }

export type ServicesOutput = { services: Group[] };
export interface ServicesCommands {
  /** 이 화면을 열었거나, 다시 읽으라고 했다. */
  services: object;
  login: { agent: AgentName; id: string };
  unlogin: { agent: AgentName; id: string };
}

const noteOf = ({ state, why }: Seen): string => {
  if (why !== undefined) return why ? say("Could not log in: {why}", { why }) : say("Could not log in");
  if (state === "login") return say("Log in to use it");
  if (state === "waiting") return say("Waiting for you to log in in the browser");
  if (state === "failed") return say("Could not connect");
  return state === "off" ? say("Turned off") : "";
};

export function servicesFeature({ backbone: { agents, services }, sendNew, forget }: App<ServicesOutput> & { forget: (kind: "services") => void }) {
  /** 깔린 에이전트. 이 화면을 열기 전에는 없다. */
  let names: AgentName[] | undefined;
  const tell = () => {
    if (names) sendNew({ services: names.map((agent): Group => {
      const { asking, list } = services.seen(agent);
      const rows = list?.map((one): Row => ({ id: one.id, name: serviceName(one.id), state: one.state, note: noteOf(one) })) ?? null;
      return { agent, ...providerOf(agent === "claude" ? "claude-code" : agent)!, asking, rows, note: rows?.length ? "" : asking ? say("Asking which services are connected…") : rows ? say("No services are connected.") : say("Could not read the connected services.") };
    }) });
  };
  services.watchers.add(tell);

  const actions: Actions<ServicesCommands> = {
    services: () => void agents.ready().then((ready) => {
      names = ready;
      for (const agent of ready) void services.look(agent);
      tell();
    }),
    login: ({ agent, id }) => void services.login(agent, id),
    unlogin: ({ agent, id }) => services.cancel(agent, id),
  };
  return {
    actions,
    /** 말이 바뀌었다. */
    again: () => { forget("services"); tell(); },
    stop: () => void services.watchers.delete(tell),
  };
}
