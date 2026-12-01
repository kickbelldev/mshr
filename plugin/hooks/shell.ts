// 셸 명령 한 줄에서 실제 msh 호출을 찾는다. 패널이 언제 열리고 어느 그래프를 볼지 이것으로 정한다.
// 셸을 다 해석하지는 않는다: 따옴표, 구분자(; && || | 줄바꿈), 앞에 붙는 환경 변수와 흔한 감싸개(npx, exec, env …)만 다룬다.

export type MshCall = {
  /** -g name, --graph=name, MSHR_GRAPH=name. 없으면 기본 그래프 */
  graph?: string
  /** 명령 이름 (run, status …). msh --version처럼 없을 수도 있다 */
  command?: string
}

/** 그래프를 다루지 않는 명령: 패널이 보는 그래프를 바꾸지 않는다. */
export const NO_GRAPH = new Set(['skill', 'projects', 'help', 'mcp'])

/** 따옴표를 지키며 단어로 나눈다. 구분자는 따로 ';'로 돌려준다. */
export function words(command: string): string[] {
  const out: string[] = []
  let cur = ''
  let has = false
  const push = () => {
    if (has) out.push(cur)
    cur = ''
    has = false
  }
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
    } else if (c === ';' || c === '\n' || c === '|' || c === '&' || c === '(' || c === ')' || c === '`') {
      push()
      // && || |& 는 한 구분자로
      while (i + 1 < command.length && '&|'.includes(command[i + 1]!) && (c === '&' || c === '|')) i++
      out.push(';')
    } else if (c === '$' && command[i + 1] === '(') {
      push()
      out.push(';')
      i++
    } else {
      cur += c
      has = true
    }
  }
  push()
  return out
}

const ENV = /^[A-Za-z_][A-Za-z0-9_]*=/
/** 다음 단어를 명령으로 실행하는 감싸개. 뒤따르는 옵션(-로 시작)은 건너뛴다. */
const WRAPPERS = new Set(['exec', 'command', 'env', 'time', 'nohup', 'npx', 'pnpx', 'bunx'])

const isMsh = (word: string) => word === 'msh' || word.endsWith('/msh') || word === '@mshr/cli' || word.startsWith('@mshr/cli@')

/** 단순 명령 하나(단어들)가 msh 호출이면 그 그래프를 돌려준다. */
function callIn(cmd: string[]): MshCall | undefined {
  let i = 0
  let envGraph: string | undefined
  for (;;) {
    const w = cmd[i]
    if (w === undefined) return undefined
    if (ENV.test(w)) {
      if (w.startsWith('MSHR_GRAPH=')) envGraph = w.slice('MSHR_GRAPH='.length)
      i++
    } else if (WRAPPERS.has(w) || ((w === 'pnpm' || w === 'yarn' || w === 'bun') && (cmd[i + 1] === 'exec' || cmd[i + 1] === 'dlx' || cmd[i + 1] === 'x'))) {
      i += w === 'pnpm' || w === 'yarn' || w === 'bun' ? 2 : 1
      while (cmd[i]?.startsWith('-')) i++
    } else break
  }
  if (!isMsh(cmd[i]!)) return undefined
  const args = cmd.slice(i + 1)
  let graph = envGraph
  let command: string | undefined
  for (let k = 0; k < args.length; k++) {
    const a = args[k]!
    // msh는 -g를 명령 이름 앞뒤 어디서든 받는다 (msh -g b run, msh run -g b). 따옴표 안의 글은 이미 한 단어다.
    if (a === '-g' || a === '--graph') graph = args[++k]
    else if (a.startsWith('--graph=')) graph = a.slice('--graph='.length)
    else if (command === undefined && !a.startsWith('-')) command = a
  }
  return { ...(graph ? { graph } : {}), ...(command ? { command } : {}) }
}

/** 셸 명령 안의 마지막 msh 호출. 없으면 undefined. */
export function mshCall(command: string): MshCall | undefined {
  let last: MshCall | undefined
  let cmd: string[] = []
  for (const w of [...words(command), ';']) {
    if (w === ';') {
      last = callIn(cmd) ?? last
      cmd = []
    } else cmd.push(w)
  }
  return last
}
