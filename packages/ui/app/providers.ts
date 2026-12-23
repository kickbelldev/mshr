import antigravity from "./logos/antigravity.svg";
import claude from "./logos/claude.svg";
import codex from "./logos/codex.svg";

/**
 * 에이전트를 실행하는 쪽의 로고. 이름은 core가 실어 준 값과 맞춘다: 클라이언트 커넥터 이름(claude-code, codex, antigravity)과
 * 내장 러너 이름(claude, codex). 명령이나 표시 이름에서 짐작하지 않는다. 여기 없는 이름은 로봇 아이콘과 글자로 보인다.
 * 그림은 LobeHub Icons(MIT)의 브랜드 색 로고다 (Codex는 흰 사각 바탕을 뺐다). 상표는 각 회사의 것이다.
 */
export interface Provider {
  label: string;
  logo: string;
}

const providers = new Map<string, Provider>([
  ["claude", { label: "Claude", logo: claude }],
  ["claude-code", { label: "Claude Code", logo: claude }],
  ["codex", { label: "Codex", logo: codex }],
  ["antigravity", { label: "Antigravity", logo: antigravity }],
]);

export const providerOf = (name: string | undefined) => name === undefined ? undefined : providers.get(name);
