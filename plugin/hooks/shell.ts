// 셸 명령 한 줄에서 실제 msh 호출을 찾고, 그 호출이 "어느 폴더에서 어느 그래프로" 돌았는지 알아낸다.
// 패널은 이 대상(target)을 그대로 따라간다.
//
// 셸을 다 해석하지는 않는다. 다루는 것: 따옴표, 구분자(; && || | 줄바꿈), 서브셸 ( … )과 $( … ),
// heredoc 본문, 앞에 붙는 환경 변수(MSHR_GRAPH, MSHR_ROOT), 흔한 감싸개(npx, exec, env …), cd/pushd.
// cd 대상을 알 수 없으면($VAR, ~, -) 폴더를 모른다고 돌려준다: 패널은 짐작하지 않고 보던 대상을 지킨다.

/** 그래프를 다루지 않는 명령: 패널이 보는 대상을 바꾸지 않는다. */
export const NO_GRAPH = new Set(['skill', 'projects', 'help', 'mcp'])

/** msh 호출의 대상: 어느 폴더(절대 경로)의 어느 그래프(없으면 기본). */
export type CallTarget = { dir: string; graph?: string }

export type MshCall = {
  /** 명령 이름 (run, status …) */
  command: string
  /**
   * 호출이 돈 대상. 알 수 없으면 undefined: cd 대상이 $VAR·~·-였거나,
   * || 뒤라서 이 호출이 실제로 돌았는지(또는 앞의 호출이 마지막인지) 알 수 없을 때.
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
 * 단순 명령 하나를 본다. cd면 폴더를 바꾸고(null: 알 수 없음), msh 호출이면 대상을 돌려준다.
 * dir: 이 명령이 도는 폴더 (null이면 알 수 없음).
 */
function step(cmd: string[], dir: string | null): { dir: string | null; call?: { command: string; graph?: string; dir: string | null } } {
  let i = 0
  let graph: string | undefined
  let root: string | undefined
  for (;;) {
    const w = cmd[i]
    if (w === undefined) return { dir }
    if (ENV.test(w)) {
      if (w.startsWith('MSHR_GRAPH=')) graph = w.slice('MSHR_GRAPH='.length) || undefined
      if (w.startsWith('MSHR_ROOT=')) root = w.slice('MSHR_ROOT='.length) || undefined
      i++
    } else if (WRAPPERS.has(w) || (RUNNERS.has(w) && ['exec', 'dlx', 'x'].includes(cmd[i + 1] ?? ''))) {
      i += RUNNERS.has(w) ? 2 : 1
      while (cmd[i]?.startsWith('-')) i++
    } else break
  }
  const exe = cmd[i]!
  if (exe === 'cd' || exe === 'pushd') {
    const target = cmd.slice(i + 1).find(a => !a.startsWith('-') || a === '-')
    return { dir: dir === null || opaque(target) ? null : resolvePath(dir, target!) }
  }
  if (!isMsh(exe)) return { dir }
  let command: string | undefined
  const args = cmd.slice(i + 1)
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    // msh는 -g를 명령 이름 앞뒤 어디서든 받는다 (msh -g b run, msh run -g b). 따옴표 안의 글은 이미 한 단어다.
    if (a === '-g' || a === '--graph') graph = args[++k]
    else if (a.startsWith('--graph=')) graph = a.slice('--graph='.length)
    else if (command === undefined && !a.startsWith('-')) command = a
  }
  if (command === undefined || NO_GRAPH.has(command)) return { dir }
  const where = root !== undefined ? (opaque(root) || dir === null ? null : resolvePath(dir, root)) : dir
  return { dir, call: { command, ...(graph ? { graph } : {}), dir: where } }
}

/**
 * 셸 명령 안에서 그래프를 다루는 마지막 msh 호출과 그 대상. 호출이 없으면 undefined.
 * cwd: 셸이 시작한 폴더 (세션 폴더). 서브셸 ( … ) 안의 cd는 서브셸이 끝나면 되돌린다.
 *
 * || 뒤의 명령은 앞이 실패했을 때만 돈다. 그래서 || 뒤(다음 ; 전까지)에 그래프 호출이 있으면
 * 어느 호출이 마지막으로 돌았는지 알 수 없다: 대상을 비워 돌려주고, 패널은 보던 대상을 지킨다.
 * &&는 앞이 성공했다고 본다 (cd x && msh run).
 *
 * 폴더도 같다: || 뒤의 cd는 돌았는지 모르므로 그 뒤의 폴더는 모른다(null). ;로도 되살아나지 않는다
 * (true || cd /tmp; msh status 는 / 일 수도 /tmp 일 수도 있다). 파이프(|)의 각 명령은 서브셸이라
 * 그 안의 cd는 밖의 폴더를 바꾸지 않는다.
 */
export function mshCall(command: string, cwd = '/'): MshCall | undefined {
  let last: MshCall | undefined
  let dir: string | null = cwd
  let maybe = false // || 뒤: 이 뒤의 명령은 돌았는지 모른다
  const stack: { dir: string | null; maybe: boolean }[] = []
  let cmd: string[] = []
  let prev: Op | undefined
  const flush = (next: Op) => {
    const r = step(cmd, dir)
    if (prev === '|' || next === '|') {
      // 파이프 안의 cd는 그 명령의 서브셸에서만 효과가 있다
    } else if (r.dir !== dir) dir = maybe ? null : r.dir
    if (r.call) {
      const { command: name, graph, dir: where } = r.call
      const known = !maybe && where !== null
      last = { command: name, ...(known ? { target: { dir: where!, ...(graph ? { graph } : {}) } } : {}) }
    }
    cmd = []
  }
  for (const t of [...tokens(command), { op: ';' } as Token]) {
    if ('word' in t) {
      cmd.push(t.word)
      continue
    }
    flush(t.op)
    prev = t.op
    if (t.op === '||') maybe = true
    else if (t.op === ';') maybe = stack.length ? stack[stack.length - 1]!.maybe : false
    else if (t.op === '(') stack.push({ dir, maybe })
    else if (t.op === ')') {
      const top = stack.pop()
      if (top) dir = top.dir
      // 서브셸 안에서 ||를 만났으면 그 뒤로도 모른다
      maybe = maybe || (top?.maybe ?? false)
    }
  }
  return last
}
