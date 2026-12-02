// mshr 사이드 패널: 지금 세션 디렉터리의 msh 그래프 상태를 대화 옆에 띄운다.
// 데스크톱 앱, VS Code, 터미널(넓을 때), 모바일에서 Claude Code가 패널로 그린다.
// msh는 플러그인에 들어 있는 bin/msh(번들)로 부른다. 별도 설치가 필요 없다.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, NodeRow } from '../types'
import { Follow, projectFor, type Ticket } from './follow'
import { mshCall } from './shell'

const PANE = 'mshr'
const TITLE = 'mshr'
const POLL_MS = 2000
/** 느리게 읽을 때는 이 틱마다 한 번 (10초) */
const SLOW_EVERY = 5

/**
 * 얼마나 자주 다시 읽을지. 도는 노드가 있으면 자주(fast). 안 끝난 노드가 있지만 지금 아무것도 돌지 않으면
 * (에이전트나 팀원을 기다림, 그 뒤의 pending) 다른 세션이 바꿀 수 있으니 가끔(slow). 다 끝났거나 오류면 멈춘다(stop).
 */
export const pace = (b: Board): 'fast' | 'slow' | 'stop' => {
  if (b.error) return 'stop'
  if (b.nodes.some(n => n.status === 'running' || n.status === 'claimed' || (n.status === 'ready' && (n.kind === 'run' || n.route === 'headless')))) return 'fast'
  if (b.nodes.some(n => n.status === 'pending' || n.status === 'ready')) return 'slow'
  return 'stop'
}

// 필드를 바꾸면 태그도 바꾼다: 이전 버전이 저장한 값은 리로드 후에도 남는다.
const board = atom({ plugin: 'mshr', key: 'board' } as const, null, { shape: 'board-2' })

type StatusJson = {
  nodes: Record<string, { status: string; summary?: string; route?: { kind: NonNullable<NodeRow['route']> }; owner?: string; claimedBy?: string }>
}
type GraphJson = { graph: { nodes: Record<string, { run?: string; agent?: string; title?: string }> } }


const firstLine = (text: string | undefined): string | undefined => {
  if (!text) return undefined
  const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '' && !/^exit \d+$/.test(l))
  return lines[lines.length - 1]
}

export const toRows = (status: StatusJson, graph: GraphJson | undefined): NodeRow[] =>
  Object.entries(status.nodes).map(([id, n]) => {
    const spec = graph?.graph.nodes[id]
    const kind = spec?.agent !== undefined || n.route !== undefined ? 'agent' : 'run'
    const line = kind === 'agent' && n.status !== 'succeeded' ? firstLine(spec?.agent) : firstLine(n.summary)
    const title = typeof spec?.title === 'string' && spec.title !== '' ? spec.title : undefined
    // 누가 처리하는지는 msh가 정한 그대로 쓴다 (core의 routeOf). 패널이 따로 짐작하지 않는다.
    return {
      id,
      kind,
      status: n.status,
      ...(title ? { title } : {}),
      ...(line ? { line } : {}),
      ...(n.route ? { route: n.route.kind } : {}),
      ...(n.owner ? { owner: n.owner } : {}),
      ...(n.claimedBy ? { claimedBy: n.claimedBy } : {}),
    }
  })

/** 상태 글: 리드 몫의 대기 노드만 "your turn". 팀·역할 몫은 누구를 기다리는지, 헤드리스는 곧 시작(queued). */
export const stateText = (n: NodeRow): string => {
  if (n.kind === 'agent' && n.status === 'ready') return n.route === 'lead' || n.route === undefined ? 'your turn' : n.route === 'headless' ? 'queued' : `waiting for ${n.owner}`
  if (n.status === 'claimed' && n.claimedBy) return `working · ${n.claimedBy}`
  return n.status
}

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
    [count(n => n.status === 'ready' && n.kind === 'agent' && (n.route === 'lead' || n.route === undefined)), 'waiting for you'],
    [count(n => n.status === 'ready' && (n.route === 'team' || n.route === 'role')), 'waiting for members'],
    [count(n => n.status === 'failed'), 'failed'],
    [count(n => n.status === 'blocked'), 'blocked'],
  ]
  const said = parts.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`)
  return `${nodes.length} nodes${said.length ? `: ${said.join(', ')}` : ''}`
}

let tick: { cancel: () => void } | undefined
/** 패널이 보여 주는 그래프. 마지막으로 msh를 부른 명령을 따른다. */
const follow = new Follow()

/** 대상 하나를 읽는다. 읽는 사이 더 새 조회가 시작됐거나 대상이 바뀌었으면 undefined를 돌려주고 화면은 그대로 둔다. */
async function refresh($: EngineInterface, t: Ticket = follow.ticket()): Promise<Board | undefined> {
  const cwd = t.dir ?? (await $.session.cwd())
  const msh = `${$.plugin.root}/bin/msh`
  const g = t.graph ? ['-g', t.graph] : []
  const named = t.graph ? { graph: t.graph } : {}
  let next: Board
  try {
    const status = await $.process.run([msh, ...g, 'status', '--json'], { cwd, timeoutMs: 10_000 })
    if (status.exitCode !== 0) {
      next = { at: await $.clock.now(), cwd, ...named, nodes: [], error: (status.stderr || status.stdout).trim().replace(/^msh: /, '') }
    } else {
      const graph = await $.process.run([msh, ...g, 'graph', '--json'], { cwd, timeoutMs: 10_000 })
      const parsed = graph.exitCode === 0 ? (JSON.parse(graph.stdout) as GraphJson) : undefined
      next = { at: await $.clock.now(), cwd, ...named, nodes: toRows(JSON.parse(status.stdout) as StatusJson, parsed) }
    }
  } catch (err) {
    next = { at: await $.clock.now(), cwd, ...named, nodes: [], error: String(err) }
  }
  if (!follow.current(t)) return undefined
  await update($, board, () => next)
  return next
}

/**
 * 그래프가 움직이는 동안 다시 읽는다: 도는 노드가 있으면 2초, 기다리는 노드만 있으면 10초마다.
 * 다 끝나면 멈추고, msh 호출이 다시 깨운다. 지난 대상의 늦은 결과로는 속도를 바꾸지 않는다.
 */
function watch($: EngineInterface): void {
  if (tick) return
  let n = 0
  let slow = false
  let busy = false
  tick = $.clock.every(POLL_MS, () => {
    n++
    // 앞 조회가 아직 오는 중이면 겹쳐 보내지 않는다 (새 조회가 앞 조회를 낡게 해서 화면이 영영 안 바뀌지 않게)
    if (busy || (slow && n % SLOW_EVERY !== 0)) return
    busy = true
    void refresh($).finally(() => (busy = false)).then(b => {
      if (!b) return
      const p = pace(b)
      slow = p === 'slow'
      if (p === 'stop') {
        tick?.cancel()
        tick = undefined
      }
    })
  })
}

/**
 * 이 세션에서 아직 그래프를 정하지 않았으면, 이 프로젝트에서 마지막으로 쓴 그래프를 되살린다 (msh projects).
 * 프로젝트를 찾았으면 true.
 */
async function restore($: EngineInterface): Promise<boolean> {
  const cwd = await $.session.cwd()
  const msh = `${$.plugin.root}/bin/msh`
  const pending = follow.restore()
  try {
    const r = await $.process.run([msh, 'projects', '--json'], { cwd, timeoutMs: 10_000 })
    const hit = r.exitCode === 0 ? projectFor(cwd, (JSON.parse(r.stdout) as { projects: { path: string; graph?: string }[] }).projects) : undefined
    if (!hit) return false
    // 기록된 그래프가 그새 지워졌으면 기본 그래프를 본다.
    const there = !hit.graph || (await $.process.run([msh, '-g', hit.graph, 'status', '--json'], { cwd: hit.path, timeoutMs: 10_000 })).exitCode === 0
    pending.offer({ dir: hit.path, ...(there && hit.graph ? { graph: hit.graph } : {}) })
    return true
  } catch {
    return false
  }
}

/** t: 이 표시를 부른 쪽이 고른 그래프. 패널을 여는 사이 다른 호출이 그래프를 바꾸면 이 조회는 버려진다. */
async function show($: EngineInterface, asked: boolean, t: Ticket = follow.ticket()): Promise<void> {
  await $.ui.open({ id: PANE, title: TITLE, ...(asked ? { focus: true as const } : {}) })
  await refresh($, t)
  watch($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: 'mshr-pane', description: 'Show the msh task graph of this project in a side pane' })
    // 이 프로젝트에서 msh를 쓴 적이 있거나 기본 그래프가 있으면 패널을 띄워 둔다 (이름 있는 그래프만 있어도).
    let here = await restore($)
    if (!here) {
      try {
        await $.fs.stat(`${await $.session.cwd()}/.mshr/graph.json`)
        here = true
      } catch {
        // 그래프 없음: msh를 처음 부를 때 연다.
      }
    }
    if (here) await show($, false).catch(() => undefined)
    return started
  })

  on('command.run', { command: 'mshr-pane' }, async $ => {
    if (!follow.known) await restore($)
    await show($, true)
    const b = await read($, board)
    return { text: b?.error ? `mshr: ${b.error}` : 'mshr pane opened.' }
  })

  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    // 패널은 덤이다: 실패해도 Bash 결과는 그대로 돌려준다.
    // 그래프를 다루는 msh 호출을 봤으면 그 호출이 돈 폴더·그래프를 따라간다.
    // 대상을 알 수 없는 호출(cd $X, || 뒤)이면 짐작하지 않고, 보던 대상을 다시 읽기만 한다.
    const call = mshCall(e.command, await $.session.cwd())
    if (call) {
      if (call.target) follow.choose(call.target)
      await show($, false, follow.ticket()).catch(() => undefined)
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
              {ICON[n.status] ?? '·'} {n.title ? `${n.title} (${n.id})` : n.id}  {stateText(n)}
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
