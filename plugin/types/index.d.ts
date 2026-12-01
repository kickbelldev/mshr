// mshr 패널이 세션 상태($.state)에 두는 값. claude plugin validate가 이 계약으로 검사한다.
export type NodeRow = {
  id: string
  kind: 'run' | 'agent'
  status: string
  /** 사람이 읽는 이름 (그래프의 title) */
  title?: string
  /** 요약 첫 줄 (run: 출력 끝, agent: 지시문) */
  line?: string
}

export type Board = {
  /** 마지막으로 읽은 시각 (ms) */
  at: number
  /** 그래프가 있는 디렉터리 (세션 cwd) */
  cwd: string
  /** 이름 있는 그래프 (msh -g). 없으면 기본 그래프 */
  graph?: string
  nodes: NodeRow[]
  /** 그래프가 없거나 msh가 실패했을 때 */
  error?: string
}

declare module 'claude-code' {
  interface PluginState {
    mshr: { board: Shaped<Board | null> }
  }
}
