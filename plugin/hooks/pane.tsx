// mshr 사이드 패널: 지금 세션 디렉터리의 msh 그래프 상태를 대화 옆에 띄운다.
// 데스크톱 앱, VS Code, 터미널(넓을 때), 모바일에서 Claude Code가 패널로 그린다.
// msh는 플러그인에 들어 있는 bin/msh(번들)로 부른다. 별도 설치가 필요 없다.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, NodeRow } from '../types'

const PANE = 'mshr'
const TITLE = 'mshr'
const POLL_MS = 2000
/** 이 상태인 노드가 있으면 그래프가 아직 움직이는 중이라 계속 읽는다. */
const LIVE = new Set(['pending', 'ready', 'running', 'claimed'])

// 필드를 바꾸면 태그도 바꾼다: 이전 버전이 저장한 값은 리로드 후에도 남는다.
const board = atom({ plugin: 'mshr', key: 'board' } as const, null, { shape: 'board-1' })

type StatusJson = { nodes: Record<string, { status: string; summary?: string }> }
type GraphJson = { graph: { nodes: Record<string, { run?: string; agent?: string; title?: string }> } }

/** 셸 명령 한 토막이 msh를 부르는지 (msh, ./bin/msh, npx @mshr/cli). */
const MSH = /(^|[\s;&|(`/])msh(\s|$)|@mshr\/cli/

/**
 * 셸 명령 안의 실제 msh 호출을 찾는다: 따옴표 안의 글은 빼고 본다 (git grep "use msh run", --summary 'rg -g x').
 * 마지막 호출의 그래프(-g name, --graph=name, MSHR_GRAPH=name)를 함께 돌려준다. 호출이 없으면 undefined.
 */
export const mshCall = (command: string): { graph?: string } | undefined => {
  const quoted: string[] = []
  const bare = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, q => `\u0000${quoted.push(q) - 1}\u0000`)
  const unquote = (v: string) => v.replace(/\u0000(\d+)\u0000/g, (_, i: string) => quoted[Number(i)]!.slice(1, -1))
  const calls = bare.split(/&&|\|\||[;|\n]/).filter(c => MSH.test(c))
  const last = calls[calls.length - 1]
  if (last === undefined) return undefined
  const m = /(?:^|\s)(?:-g|--graph)(?:\s+|=)(\S+)/.exec(last.slice(last.search(MSH))) ?? /(?:^|\s)MSHR_GRAPH=(\S+)/.exec(last)
  return m ? { graph: unquote(m[1]!) } : {}
}

export const callsMsh = (command: string): boolean => mshCall(command) !== undefined
export const graphOf = (command: string): string | undefined => mshCall(command)?.graph

const firstLine = (text: string | undefined): string | undefined => {
  if (!text) return undefined
  const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '' && !/^exit \d+$/.test(l))
  return lines[lines.length - 1]
}

export const toRows = (status: StatusJson, graph: GraphJson | undefined): NodeRow[] =>
  Object.entries(status.nodes).map(([id, n]) => {
    const spec = graph?.graph.nodes[id]
    const kind = spec?.agent !== undefined ? 'agent' : 'run'
    const line = kind === 'agent' && n.status !== 'succeeded' ? firstLine(spec?.agent) : firstLine(n.summary)
    const title = typeof spec?.title === 'string' && spec.title !== '' ? spec.title : undefined
    return { id, kind, status: n.status, ...(title ? { title } : {}), ...(line ? { line } : {}) }
  })

const ICON: Record<string, string> = {
  succeeded: '✓',
  cached: '✓',
  running: '●',
  claimed: '◐',
  ready: '?',
  pending: '○',
  failed: '✗',
  blocked: '⊘',
  skipped: '–',
}

const COLOR: Record<string, string | undefined> = {
  succeeded: 'success',
  cached: 'success',
  running: 'claude',
  claimed: 'claude',
  ready: 'suggestion',
  failed: 'error',
  blocked: 'warning',
}

/** "6 nodes: 3 succeeded, 1 running, 1 waiting for you, 1 failed" */
export const headline = (nodes: NodeRow[]): string => {
  const count = (pred: (n: NodeRow) => boolean) => nodes.filter(pred).length
  const parts: [number, string][] = [
    [count(n => n.status === 'succeeded' || n.status === 'cached' || n.status === 'skipped'), 'done'],
    [count(n => n.status === 'running' || n.status === 'claimed'), 'running'],
    [count(n => n.status === 'ready' && n.kind === 'agent'), 'waiting for you'],
    [count(n => n.status === 'failed'), 'failed'],
    [count(n => n.status === 'blocked'), 'blocked'],
  ]
  const said = parts.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`)
  return `${nodes.length} nodes${said.length ? `: ${said.join(', ')}` : ''}`
}

let tick: { cancel: () => void } | undefined
/** 패널이 보여 주는 그래프. 마지막으로 msh를 부른 명령을 따른다. */
let named: string | undefined

async function refresh($: EngineInterface): Promise<Board> {
  const cwd = await $.session.cwd()
  const msh = `${$.plugin.root}/bin/msh`
  const g = named ? ['-g', named] : []
  let next: Board
  try {
    const status = await $.process.run([msh, ...g, 'status', '--json'], { cwd, timeoutMs: 10_000 })
    if (status.exitCode !== 0) {
      next = { at: await $.clock.now(), cwd, ...(named ? { graph: named } : {}), nodes: [], error: (status.stderr || status.stdout).trim().replace(/^msh: /, '') }
    } else {
      const graph = await $.process.run([msh, ...g, 'graph', '--json'], { cwd, timeoutMs: 10_000 })
      const parsed = graph.exitCode === 0 ? (JSON.parse(graph.stdout) as GraphJson) : undefined
      next = { at: await $.clock.now(), cwd, ...(named ? { graph: named } : {}), nodes: toRows(JSON.parse(status.stdout) as StatusJson, parsed) }
    }
  } catch (err) {
    next = { at: await $.clock.now(), cwd, nodes: [], error: String(err) }
  }
  await update($, board, () => next)
  return next
}

/** 그래프가 움직이는 동안만 2초마다 읽는다. 끝나면 멈추고, msh 호출이 다시 깨운다. */
function watch($: EngineInterface): void {
  if (tick) return
  tick = $.clock.every(POLL_MS, () => {
    void refresh($).then(b => {
      if (b.error || !b.nodes.some(n => LIVE.has(n.status) && !(n.kind === 'agent' && n.status === 'ready'))) {
        tick?.cancel()
        tick = undefined
      }
    })
  })
}

async function show($: EngineInterface, asked: boolean): Promise<void> {
  await $.ui.open({ id: PANE, title: TITLE, ...(asked ? { focus: true as const } : {}) })
  await refresh($)
  watch($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'mshr-pane', description: 'Show the msh task graph of this project in a side pane' })
    // 이 디렉터리에 이미 그래프가 있으면 패널을 띄워 둔다.
    try {
      await $.fs.stat(`${await $.session.cwd()}/.mshr/graph.json`)
      await show($, false)
    } catch {
      // 그래프 없음: msh를 처음 부를 때 연다.
    }
    return started
  })

  on('command.run', { command: 'mshr-pane' }, async $ => {
    await show($, true)
    const b = await read($, board)
    return { text: b?.error ? `mshr: ${b.error}` : 'mshr pane opened.' }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    // 패널은 덤이다: 실패해도 Bash 결과는 그대로 돌려준다.
    const call = mshCall(e.command)
    if (call) {
      named = call.graph
      await show($, false).catch(() => undefined)
    }
    return ran
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const b = await read($, board)
    if (!b) return <Text dimColor>Reading the graph…</Text>
    if (b.error) {
      return (
        <Box flexDirection="column">
          <Text dimColor>No msh graph here yet.</Text>
          <Text dimColor wrap="wrap">{b.error}</Text>
        </Box>
      )
    }
    const room = Math.max(1, (e.props.scroll?.bodyRows ?? 24) - 2)
    return (
      <Box flexDirection="column">
        <Text weight="semibold">{headline(b.nodes)}{b.graph ? ` · graph ${b.graph}` : ''}</Text>
        {b.nodes.slice(0, room).map(n => (
          <Box flexDirection="column">
            <Text color={COLOR[n.status]} dimColor={n.status === 'pending' || n.status === 'skipped'} wrap="truncate-end">
              {ICON[n.status] ?? '·'} {n.title ? `${n.title} (${n.id})` : n.id}  {n.status === 'ready' && n.kind === 'agent' ? 'your turn' : n.status}
            </Text>
            {n.line && (
              <Text dimColor wrap="truncate-end">
                {'   '}{n.line}
              </Text>
            )}
          </Box>
        ))}
        {b.nodes.length > room && <Text dimColor>… {b.nodes.length - room} more (msh status)</Text>}
      </Box>
    )
  })
}
