// mshr 패널이 세션 상태($.state)에 두는 값. claude plugin validate가 이 계약으로 검사한다.
export type NodeRow = {
  id: string
  kind: 'run' | 'agent' | 'approval'
  status: string
  /** 사람이 읽는 이름 (그래프의 title) */
  title?: string
  /** 요약 첫 줄 (run: 출력 끝, agent: 지시문) */
  line?: string
  /** 에이전트 노드를 누가 처리하나 (msh map --json의 route.kind, core의 routeOf) */
  route?: 'user' | 'lead' | 'team' | 'role' | 'headless'
  /** 담당자 이름 (lead agent, team a/backend, role qa, 러너 이름) */
  owner?: string
  /** 지금 맡은 쪽 */
  claimedBy?: string
  /** 화면에 보일 단계 (msh map --json의 phase, core의 phaseOf). 상태 글과 머리말은 이 값만 본다 */
  phase: 'done' | 'failed' | 'blocked' | 'working' | 'queued' | 'user' | 'lead' | 'member' | 'pending' | 'removed'
}

export type Board = {
  /** 마지막으로 읽은 시각 (ms) */
  at: number
  /** 그래프가 있는 디렉터리 (세션 cwd) */
  cwd: string
  /** 이름 있는 그래프 (msh -g). 없으면 기본 그래프 */
  graph?: string
  nodes: NodeRow[]
  /** 다시 읽을 속도 (msh map --json의 pace, core의 paceOf) */
  pace?: 'fast' | 'slow' | 'stop'
  /** 그래프가 없거나 msh가 실패했을 때 */
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    mshr: { board: Shaped<Board | null> }
  }
}
