// 패널이 어느 그래프를 보는지와, 그 조회가 아직 유효한지.
// 그래프가 바뀌면 세대(gen)가 오른다: 바뀌기 전에 시작한 조회의 결과는 화면도 타이머도 건드리지 않는다.

export type Ticket = { gen: number; graph?: string }

export class Follow {
  graph?: string
  gen = 0
  /** 이 세션에서 그래프를 정했는지 (msh 호출을 봤거나 최근 기록에서 되살렸다) */
  known = false

  choose(graph: string | undefined): void {
    if (!this.known || graph !== this.graph) {
      this.graph = graph
      this.gen++
    }
    this.known = true
  }

  ticket(): Ticket {
    return { gen: this.gen, ...(this.graph ? { graph: this.graph } : {}) }
  }

  current(t: Ticket): boolean {
    return t.gen === this.gen
  }
}

/** msh projects --json 결과에서 cwd(또는 그 위 폴더)의 프로젝트를 찾는다. 가장 깊은 것. */
export function projectFor(cwd: string, projects: { path: string; graph?: string }[]): { path: string; graph?: string } | undefined {
  const inside = (p: string) => cwd === p || cwd.startsWith(p.endsWith('/') ? p : `${p}/`)
  return projects.filter(p => inside(p.path)).sort((a, b) => b.path.length - a.path.length)[0]
}
