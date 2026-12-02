// 셸 명령 한 줄에서 실제 msh 호출을 찾고, 그 호출이 "어느 폴더에서 어느 그래프로" 돌았는지 알아낸다.
// 패널은 이 대상(target)을 그대로 따라간다.
//
// 셸을 다 해석하지는 않는다. 다루는 것: 따옴표, 구분자(; && || | 줄바꿈), 서브셸 ( … )과 $( … ),
// heredoc 본문, 환경 변수(MSHR_GRAPH, MSHR_ROOT: 앞에 붙이기, export, unset), 흔한 감싸개(npx, exec, env …), cd/pushd/popd.
// cd 대상을 알 수 없으면($VAR, ~, -) 폴더를 모른다고 돌려준다: 패널은 짐작하지 않고 보던 대상을 지킨다.

/** 그래프를 다루지 않는 명령: 패널이 보는 대상을 바꾸지 않는다. */
export const NO_GRAPH = new Set(['skill', 'projects', 'help', 'mcp'])

/** msh 호출의 대상: 어느 폴더(절대 경로)의 어느 그래프(없으면 기본). */
export type CallTarget = { dir: string; graph?: string }

export type MshCall = {
  /** 명령 이름 (run, status …) */
  command: string
  /**
   * 호출이 돈 대상. 알 수 없으면 undefined: cd 대상이 $VAR·~·-였거나, && · || 뒤라서
   * 마지막으로 돈 호출이 어느 것인지(또는 조건부 cd가 돌았는지) 알 수 없을 때.
   */
  target?: CallTarget
}

/** ;는 순서(; 줄바꿈 &), &&·||는 조건, |는 파이프 */
type Op = ';' | '&&' | '||' | '|' | '(' | ')'
type Token = { word: string } | { op: Op }

/** 따옴표를 지키며 단어와 구분자로 나눈다. heredoc 본문은 건너뛴다. */
export function tokens(command: string): Token[] {
  const out: Token[] = []
  let cur = ''
  let has = false
  const push = () => {
    if (has) out.push({ word: cur })
    cur = ''
    has = false
  }
  const lines = (from: number) => command.slice(from).split('\n')
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!
    if (c === "'") {
      const end = command.indexOf("'", i + 1)
      const stop = end < 0 ? command.length : end
      cur += command.slice(i + 1, stop)
      has = true
      i = stop
    } else if (c === '"') {
      let j = i + 1
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === '\\' && j + 1 < command.length) j++
        cur += command[j]
      }
      has = true
      i = j
    } else if (c === '\\' && i + 1 < command.length) {
      cur += command[++i]
      has = true
    } else if (c === ' ' || c === '\t') {
      push()
    } else if (c === '(' || c === ')') {
      push()
      out.push({ op: c })
    } else if (c === '$' && command[i + 1] === '(') {
      push()
      out.push({ op: '(' })
      i++
    } else if (c === '&' && command[i + 1] === '&') {
      push()
      out.push({ op: '&&' })
      i++
    } else if (c === '|' && command[i + 1] === '|') {
      push()
      out.push({ op: '||' })
      i++
    } else if (c === '|') {
      push()
      if (command[i + 1] === '&') i++ // |&
      out.push({ op: '|' })
    } else if (c === ';' || c === '\n' || c === '&' || c === '`') {
      push()
      out.push({ op: ';' })
    } else if (c === '<' && command[i + 1] === '<' && command[i + 2] !== '<') {
      // heredoc: 본문은 입력이다. <<TAG는 줄 전체가 TAG인 줄에서, <<-TAG는 앞 탭을 뗀 줄이 TAG인 줄에서 끝난다.
      push()
      let j = i + 2
      const tabs = command[j] === '-'
      if (tabs) j++
      while (command[j] === ' ' || command[j] === '\t') j++
      const m = /^(['"]?)([A-Za-z0-9_.-]+)\1/.exec(command.slice(j))
      if (!m) {
        i = j - 1
        continue
      }
      const tag = m[2]!
      const eol = command.indexOf('\n', j + m[0].length)
      // 여는 줄의 나머지(예: | msh plan -)는 명령이다
      out.push(...tokens(eol < 0 ? command.slice(j + m[0].length) : command.slice(j + m[0].length, eol)))
      if (eol < 0) return out
      let at = eol + 1
      let closed = false
      for (const line of lines(eol + 1)) {
        at += line.length + 1
        if ((tabs ? line.replace(/^\t+/, '') : line) === tag) {
          closed = true
          break
        }
      }
      if (!closed) return out // 끝나지 않은 heredoc: 나머지는 모두 본문
      out.push({ op: ';' })
      i = at - 1
    } else {
      cur += c
      has = true
    }
  }
  push()
  return out
}

/** POSIX 경로 합치기 (.과 .. 정리). */
export function resolvePath(base: string, rel: string): string {
  const parts = (rel.startsWith('/') ? rel : `${base}/${rel}`).split('/')
  const out: string[] = []
  for (const p of parts) {
    if (p === '' || p === '.') continue
    if (p === '..') out.pop()
    else out.push(p)
  }
  return `/${out.join('/')}`
}

const ENV = /^[A-Za-z_][A-Za-z0-9_]*=/
/** 다음 단어를 명령으로 실행하는 감싸개. 뒤따르는 옵션(-로 시작)은 건너뛴다. */
const WRAPPERS = new Set(['exec', 'command', 'env', 'time', 'nohup', 'npx', 'pnpx', 'bunx'])
const RUNNERS = new Set(['pnpm', 'yarn', 'bun'])
const isMsh = (word: string) => word === 'msh' || word.endsWith('/msh') || word === '@mshr/cli' || word.startsWith('@mshr/cli@')
/** 알 수 없는 폴더로 가는 cd 대상 */
const opaque = (target: string | undefined) => target === undefined || target === '-' || target.startsWith('~') || target.includes('$')

/**
 * 셸이 다음 명령에 물려주는 것 중 msh 대상에 닿는 것. null은 "알 수 없음".
 * dir: 현재 폴더. graph·root: 내보낸 MSHR_GRAPH·MSHR_ROOT (undefined면 설정 안 됨). dirs: pushd 스택.
 */
type Env = { dir: string | null; graph?: string | null; root?: string | null; dirs: (string | null)[] | null }

/** 둘 중 어느 쪽인지 모를 때: 같은 것은 남기고 다른 것은 모른다. */
function merge(a: Env, b: Env): Env {
  const pick = <T,>(x: T, y: T): T | null => (JSON.stringify(x) === JSON.stringify(y) ? x : null)
  return { dir: pick(a.dir, b.dir), graph: pick(a.graph, b.graph), root: pick(a.root, b.root), dirs: pick(a.dirs, b.dirs) }
}

/** 단순 명령 하나가 셸에 남기는 것(env)과, msh 호출이면 그 대상(알 수 없으면 null). */
function step(cmd: string[], env: Env): { env: Env; call?: { command: string; target: CallTarget | null } } {
  let i = 0
  let graph: string | null | undefined
  let root: string | null | undefined
  let assigned = false
  for (;;) {
    const w = cmd[i]
    if (w === undefined) break
    if (ENV.test(w)) {
      if (w.startsWith('MSHR_GRAPH=')) graph = w.slice('MSHR_GRAPH='.length) || undefined
      if (w.startsWith('MSHR_ROOT=')) root = w.slice('MSHR_ROOT='.length) || undefined
      assigned = true
      i++
    } else if (WRAPPERS.has(w) || (RUNNERS.has(w) && ['exec', 'dlx', 'x'].includes(cmd[i + 1] ?? ''))) {
      i += RUNNERS.has(w) ? 2 : 1
      while (cmd[i]?.startsWith('-')) i++
    } else break
  }
  const exe = cmd[i]
  const args = cmd.slice(i + 1)
  // 앞에 붙은 X=v는 그 명령에만, 홀로 선 X=v·export X=v는 뒤의 명령 모두에 (값에 $가 있으면 모름)
  const value = (v: string | null | undefined) => (v !== undefined && v !== null && v.includes('$') ? null : v)
  const set = (words: string[]): Env => {
    const next = { ...env }
    for (const w of words) {
      if (w.startsWith('MSHR_GRAPH=')) next.graph = value(w.slice('MSHR_GRAPH='.length) || undefined)
      if (w.startsWith('MSHR_ROOT=')) next.root = value(w.slice('MSHR_ROOT='.length) || undefined)
    }
    return next
  }
  if (exe === undefined) return { env: assigned ? set(cmd) : env }
  if (exe === 'export') return { env: set(args) }
  if (exe === 'unset') {
    const next = { ...env }
    if (args.includes('MSHR_GRAPH')) next.graph = undefined
    if (args.includes('MSHR_ROOT')) next.root = undefined
    return { env: next }
  }
  if (exe === 'cd' || exe === 'pushd') {
    const target = args.find(a => !a.startsWith('-') || a === '-')
    const dir = env.dir === null || opaque(target) ? null : resolvePath(env.dir, target!)
    return { env: { ...env, dir, dirs: exe === 'pushd' ? (env.dirs ? [...env.dirs, env.dir] : null) : env.dirs } }
  }
  if (exe === 'popd') {
    const dirs = env.dirs?.length ? env.dirs : null
    return { env: { ...env, dir: dirs ? dirs.at(-1)! : null, dirs: dirs ? dirs.slice(0, -1) : null } }
  }
  if (!isMsh(exe)) return { env }
  let command: string | undefined
  let flag: string | undefined
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    // msh는 -g를 명령 이름 앞뒤 어디서든 받는다 (msh -g b run, msh run -g b). 따옴표 안의 글은 이미 한 단어다.
    if (a === '-g' || a === '--graph') flag = args[++k]
    else if (a.startsWith('--graph=')) flag = a.slice('--graph='.length)
    else if (command === undefined && !a.startsWith('-')) command = a
  }
  if (command === undefined || NO_GRAPH.has(command)) return { env }
  const g = flag ?? (graph !== undefined ? value(graph) : env.graph)
  const r = root !== undefined ? value(root) : env.root
  const where = r === undefined ? env.dir : r === null || env.dir === null || opaque(r) ? null : resolvePath(env.dir, r)
  const known = where !== null && g !== null
  return { env, call: { command, target: known ? { dir: where, ...(g ? { graph: g } : {}) } : null } }
}

/**
 * 셸 명령 안에서 그래프를 다루는 마지막 msh 호출과 그 대상. 호출이 없으면 undefined.
 * cwd: 셸이 시작한 폴더 (세션 폴더).
 *
 * 한 규칙으로 본다: && · || 뒤의 명령은 돌았는지 모른다 (앞이 성공·실패했는지 모르므로).
 *  - 호출: 마지막으로 돌았을 수 있는 호출이 여럿이고 대상이 다르면 대상을 모른다 (target 없음 → 패널은 보던 대상을 지킨다).
 *    msh -g a run && msh -g b status 도 b가 안 돌았으면 a가 마지막이므로 모른다. 대상이 같으면(msh run && msh wait) 안다.
 *    조건 없이 도는 호출은 그 앞의 후보를 모두 지운다.
 *  - 폴더·내보낸 변수: 조건부 명령이 바꾼 것은 &&로 이어진 뒤 명령에는 적용하고(그 명령이 돌았다면 앞도 돌았다),
 *    ||나 목록 끝(;) 뒤에서는 안 바뀐 경우와 합쳐 다르면 모른다 (false && cd /tmp; msh status → 모름).
 *  - 서브셸 ( … )과 파이프(|)의 각 명령이 바꾼 것은 밖으로 나오지 않는다.
 */
export function mshCall(command: string, cwd = '/'): MshCall | undefined {
  type Frame = { env: Env; sure: Env; base: boolean; cond: boolean }
  let env: Env = { dir: cwd, dirs: [] }
  let sure = env // 이 목록에서 조건 없이 돈 명령까지의 env
  let base = false // 이 서브셸 자체가 조건부인가
  let cond = false // 지금 명령이 && · || 뒤인가
  const stack: Frame[] = []
  let last: string | undefined // 마지막 호출의 명령 이름
  let candidates: (CallTarget | null)[] = [] // 마지막으로 돌았을 수 있는 호출들의 대상
  let prev: Op | undefined
  let cmd: string[] = []
  const settle = () => {
    if (env !== sure) env = merge(sure, env)
    sure = env
  }
  const flush = (next: Op) => {
    if (!cmd.length) return
    const r = step(cmd, env)
    cmd = []
    if (r.call) {
      last = r.call.command
      candidates = base || cond ? [...candidates, r.call.target] : [r.call.target]
    }
    if (prev === '|' || next === '|') return // 파이프의 각 명령은 서브셸
    env = r.env
    // 서브셸 안의 폴더는 서브셸이 돌았다고 보고 따진다 (돌지 않았으면 그 안의 호출도 없다)
    if (!cond) sure = env
  }
  for (const t of [...tokens(command), { op: ';' } as Token]) {
    if ('word' in t) {
      cmd.push(t.word)
      continue
    }
    flush(t.op)
    prev = t.op
    if (t.op === '&&') cond = true
    else if (t.op === '||') {
      cond = true
      env = merge(sure, env) // ||의 오른쪽은 왼쪽 어딘가가 실패했을 때 돈다
    } else if (t.op === ';') {
      settle()
      cond = false
    } else if (t.op === '(') {
      stack.push({ env, sure, base, cond })
      base = base || cond
      sure = env
      cond = false
    } else if (t.op === ')') {
      const top = stack.pop()
      if (top) ({ env, sure, base, cond } = top)
    }
  }
  if (last === undefined) return undefined
  const first = candidates[0]
  const known = first && candidates.every(c => c && c.dir === first.dir && c.graph === first.graph)
  return { command: last, ...(known ? { target: first } : {}) }
}
