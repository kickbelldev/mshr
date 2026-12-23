// mshr 사이드 패널: 이 세션에서 msh가 다룬 그래프의 상태를 대화 옆에 띄운다.
// 어느 그래프를 보일지는 셸 명령 글을 해석해 짐작하지 않는다. msh가 실제로 돌 때 스스로 적은 사실
// (이 세션의 마지막 호출: 프로젝트 루트와 그래프, packages/cli/src/trace.ts)을 msh last로 읽는다.
// 데스크톱 앱, VS Code, 터미널(넓을 때), 모바일에서 Claude Code가 패널로 그린다.
// msh는 플러그인에 들어 있는 bin/msh(번들)로 부른다. 별도 설치가 필요 없다.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Board, NodeRow } from '../types'
import { Follow, type Ticket } from './follow'
import { phaseOf } from './phase'

const PANE = 'mshr'
const TITLE = 'mshr'
const POLL_MS = 2000
/** 느리게 읽을 때는 이 틱마다 한 번 (10초) */
const SLOW_EVERY = 5

/**
 * 얼마나 자주 다시 읽을지는 msh가 지도 데이터에 실어 준다 (core의 paceOf: 지도 화면·MCP와 같은 값).
 * fast: 도는 노드가 있다. slow: 사람·에이전트·팀원을 기다린다 (다른 세션이 바꿀 수 있다). stop: 다 끝났거나 오류.
 */
export const pace = (b: Board): 'fast' | 'slow' | 'stop' => (b.error ? 'stop' : (b.pace ?? 'stop'))

// 필드를 바꾸면 태그도 바꾼다: 이전 버전이 저장한 값은 리로드 후에도 남는다.
const board = atom({ plugin: 'mshr', key: 'board' } as const, null, { shape: 'board-4' })

/** msh map --json에서 패널이 쓰는 부분 (core의 MapData). 상태·담당·제목·요약을 한 번에, 같은 순간의 것으로 읽는다. */
type MapJson = {
  pace?: Board['pace']
  nodes: {
    id: string
    kind: 'run' | 'agent' | 'approval'
    status: string
    title?: string
    text?: string
    route?: { kind: NonNullable<NodeRow['route']> }
    owner?: string
    claimedBy?: string
    /** 화면에 보일 단계 (core의 phaseOf). 지도 화면·pace와 같은 값. */
    phase?: NodeRow['phase']
    /** 지금 상태를 만든 시도의 요약 (core가 정한다. 다시 도는 중이면 없다). */
    summary?: string
  }[]
}

const lastLine = (text: string | undefined): string | undefined => {
  if (!text) return undefined
  const lines = text.split('\n').map(l => l.trim()).filter(l => l !== '' && !/^exit \d+$/.test(l))
  return lines[lines.length - 1]
}

export const toRows = (map: MapJson): NodeRow[] =>
  map.nodes
    .filter(n => n.status !== 'removed')
    .map(n => {
      const line = n.kind !== 'run' && n.status !== 'succeeded' ? lastLine(n.text) : lastLine(n.summary)
      // 누가 처리하는지와 단계는 msh가 정한 그대로 쓴다 (core의 routeOf, phaseOf). 패널이 따로 짐작하지 않는다.
      // phase가 없는 예전 msh의 응답만 core에서 복사해 온 같은 규칙(./phase)으로 계산한다.
      return {
        id: n.id,
        kind: n.kind,
        status: n.status,
        ...(n.title ? { title: n.title } : {}),
        ...(line ? { line } : {}),
        ...(n.route ? { route: n.route.kind } : {}),
        ...(n.owner ? { owner: n.owner } : {}),
        ...(n.claimedBy ? { claimedBy: n.claimedBy } : {}),
        phase: n.phase ?? phaseOf(n),
      }
    })

/** 상태 글 (단계로 정한다): 리드 몫의 대기 노드만 "your turn". 팀·역할 몫은 누구를 기다리는지, 곧 시작하면 queued. */
export const stateText = (n: NodeRow): string => {
  switch (n.phase) {
    case 'user':
      return 'needs your approval'
    case 'lead':
      return 'your turn'
    case 'member':
      return `waiting for ${n.owner ?? 'members'}`
    case 'queued':
      return 'queued'
    case 'working':
      return n.status === 'claimed' && n.claimedBy ? `working · ${n.claimedBy}` : n.status
    default:
      return n.status
  }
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
  const count = (phase: NodeRow['phase']) => nodes.filter(n => n.phase === phase).length
  const parts: [number, string][] = [
    [count('done'), 'done'],
    [count('working'), 'running'],
    [count('user'), 'waiting for your approval'],
    [count('lead'), 'waiting for you'],
    [count('member'), 'waiting for members'],
    [count('failed'), 'failed'],
    [count('blocked'), 'blocked'],
  ]
  const said = parts.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`)
  return `${nodes.length} node${nodes.length === 1 ? '' : 's'}${said.length ? `: ${said.join(', ')}` : ''}`
}

let tick: { cancel: () => void } | undefined
/** 패널이 보여 주는 그래프. 마지막으로 msh를 부른 명령을 따른다. */
const follow = new Follow()

/** 대상 하나를 읽는다. 읽는 사이 더 새 조회가 시작됐거나 대상이 바뀌었으면 undefined를 돌려주고 화면은 그대로 둔다. */
async function refresh($: EngineInterface, t: Ticket = follow.ticket()): Promise<Board | undefined> {
  const cwd = t.dir ?? (await $.session.cwd())
  const msh = `${$.plugin.root}/bin/msh`
  const named = t.graph ? { graph: t.graph } : {}
  let next: Board
  try {
    // -C: 이 대상을 명시한다. Claude가 물려받은 MSHR_ROOT·MSHR_GRAPH(멤버 세션 등)가 덮지 못한다. 기본 그래프는 main.
    const r = await $.process.run([msh, '-C', cwd, '-g', t.graph ?? 'main', 'map', '--json'], { cwd, env: QUIET, timeoutMs: 10_000 })
    if (r.exitCode !== 0) {
      next = { at: await $.clock.now(), cwd, ...named, nodes: [], error: (r.stderr || r.stdout).trim().replace(/^msh: /, '') }
    } else {
      const map = JSON.parse(r.stdout) as MapJson
      next = { at: await $.clock.now(), cwd, ...named, nodes: toRows(map), ...(map.pace ? { pace: map.pace } : {}) }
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
 * 패널이 스스로 부르는 msh는 세션 기록을 남기지 않는다 (MSHR_NO_TRACE): 패널의 늦은 자동 조회가 사용자가 실행한
 * 호출 기록을 덮지 않게. 패널 프로세스가 세션 환경을 물려받는지와 상관없이 늘 붙인다.
 */
const QUIET = { MSHR_NO_TRACE: '1' }

type Last = {
  call: { id: string; dir: string; graph?: string } | null
  project: { path: string; graph?: string } | null
  /** 이 세션의 기록 파일. 패널은 이 파일이 바뀌었을 때만 다시 읽는다. */
  file?: string | null
}

/**
 * msh last: 이 세션에서 msh가 마지막으로 실제로 다룬 그래프와, 세션 폴더 프로젝트의 최근 기록(가장 가까운 루트).
 * 세션 이름(CLAUDE_CODE_SESSION_ID)은 Bash 명령이 받는 것과 같은 값을 넘긴다.
 */
async function lastOf($: EngineInterface): Promise<Last | undefined> {
  const cwd = await $.session.cwd()
  const env = await $.process.hookEnv().catch(() => ({}) as Record<string, string>)
  try {
    const r = await $.process.run([`${$.plugin.root}/bin/msh`, '-C', cwd, 'last', '--json'], { cwd, env: { ...env, ...QUIET }, timeoutMs: 10_000 })
    if (r.exitCode !== 0) return undefined
    const last = JSON.parse(r.stdout) as Last
    if (last.file) recordFile = last.file
    return last
  } catch {
    return undefined
  }
}

/** 세션 기록 파일과 마지막으로 본 그 파일의 상태. Bash 호출마다 이것만 보고(stat), 바뀌었을 때만 msh last를 부른다. */
let recordFile: string | undefined
let stamp: string | undefined
/** 기록 파일의 상태: 'missing'(아직 호출 없음), 알 수 없으면 null (그때는 매번 읽는다). */
async function stampOf($: EngineInterface): Promise<string | null> {
  if (!recordFile) return null
  try {
    const s = await $.fs.stat(recordFile)
    return `${s.version ?? ''}:${s.mtimeMs}:${s.size}`
  } catch (err) {
    return /ENOENT/.test(String(err)) ? 'missing' : null
  }
}

/** 마지막으로 본 호출 기록. 기록이 바뀌었을 때만(새 msh 호출이 실제로 돌았을 때만) 대상을 바꾼다. */
let seen: string | undefined

const targetOf = (dir: string, graph?: string) => ({ dir, ...(graph ? { graph } : {}) })

/**
 * 이 세션에서 아직 그래프를 정하지 않았으면 되살린다: 이어 연 세션이면 그 세션의 마지막 호출, 아니면
 * 이 폴더 프로젝트에서 마지막으로 쓴 그래프. 되살릴 것이 있으면 true.
 */
async function restore($: EngineInterface): Promise<boolean> {
  const pending = follow.restore()
  const last = await lastOf($)
  stamp = (await stampOf($)) ?? undefined
  if (last?.call) seen = last.call.id
  const hit = last?.call ? targetOf(last.call.dir, last.call.graph) : last?.project ? targetOf(last.project.path, last.project.graph) : undefined
  if (!hit) return false
  pending.offer(hit)
  return true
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
    // 명령 글은 보지 않는다 (./build.sh 안의 msh도 있다). msh가 그래프를 다루면 이 세션의 기록 파일이 바뀐다:
    // 바뀌었을 때만 기록을 읽고, 새 호출이면 그 대상으로 바꿔 보여 준다.
    const now = await stampOf($)
    if (now !== null && now === stamp) return ran
    if (now !== null) stamp = now
    // 조회 순번은 읽기 시작할 때 받는다: 병렬 Bash의 늦은 응답이 더 새 호출을 되돌리지 않게.
    const t = follow.lookup()
    const last = await lastOf($)
    if (now === null) stamp = (await stampOf($)) ?? undefined // 기록 파일을 막 알았다: 다음부터는 바뀌었을 때만
    const call = last?.call
    if (!follow.latestLookup(t) || !call || call.id === seen) return ran
    seen = call.id
    follow.choose(targetOf(call.dir, call.graph))
    await show($, false, follow.ticket()).catch(() => undefined)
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
