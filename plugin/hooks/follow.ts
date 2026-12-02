// 패널이 따라가는 대상(어느 폴더의 어느 그래프)과, 그 조회가 아직 유효한지.
// 조회마다 번호를 받고 마지막 조회만 화면과 타이머를 바꾼다 (지도 화면과 같은 규칙: ./latest).
// 대상이 바뀌면 그 전 조회는 모두 낡는다. 같은 대상을 다시 읽을 때도 늦게 온 앞 조회는 버린다.
import { Latest } from './latest'

/** 패널이 따라가는 대상. dir이 없으면 세션 폴더. graph가 없으면 기본 그래프. */
export type Target = { dir?: string; graph?: string }
export type Ticket = Target & { read: number }

const same = (a: Target, b: Target) => a.dir === b.dir && a.graph === b.graph

export class Follow {
  target: Target = {}
  /** 대상이 바뀐 횟수 (되살리기가 그 사이 고른 적이 있는지 본다) */
  gen = 0
  private reads = new Latest()
  /** 이 세션에서 대상을 정했는지 (msh 호출을 봤거나 최근 기록에서 되살렸다) */
  known = false

  /**
   * 대상을 고르는 쪽은 둘이다: 에이전트의 msh 호출(choose)과, 세션을 열 때 최근 기록에서 되살리기(restore).
   * 되살리기는 느리고(msh를 두 번 부른다) 약하다: 시작한 뒤 한 번이라도 고른 적이 있으면 결과를 버린다.
   */
  restore(): { offer: (target: Target) => void } {
    const gen = this.gen
    return {
      offer: target => {
        if (!this.known && this.gen === gen) this.choose(target)
      },
    }
  }

  choose(target: Target): void {
    const next = { ...(target.dir ? { dir: target.dir } : {}), ...(target.graph ? { graph: target.graph } : {}) }
    if (!this.known || !same(next, this.target)) {
      this.target = next
      this.gen++
      this.reads.supersede()
    }
    this.known = true
  }

  /** 새 조회의 번호표. 그 전에 받은 번호표는 모두 낡는다. */
  ticket(): Ticket {
    return { read: this.reads.ask(), ...this.target }
  }

  current(t: Ticket): boolean {
    return this.reads.current(t.read)
  }
}

/** msh projects --json 결과에서 cwd(또는 그 위 폴더)의 프로젝트를 찾는다. 가장 깊은 것. */
export function projectFor(cwd: string, projects: { path: string; graph?: string }[]): { path: string; graph?: string } | undefined {
  const inside = (p: string) => cwd === p || cwd.startsWith(p.endsWith('/') ? p : `${p}/`)
  return projects.filter(p => inside(p.path)).sort((a, b) => b.path.length - a.path.length)[0]
}
