import { expect, mock, test } from 'claude-code/testing'

import type { NodeRow } from '../types'
import { Follow } from '../hooks/follow'
import { headline, pace, stateText, toRows } from '../hooks/pane'
import { phaseOf } from '../hooks/phase'

const PANE = {
  plugin: 'mshr',
  component: 'Pane',
  requestId: 'mshr',
  props: {
    title: 'mshr',
    isFocused: false,
    bodyColumns: 40,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

// msh map --json (core의 MapData)에서 패널이 쓰는 부분. msh는 core의 phaseOf로 정한 phase를 노드마다 싣는다.
type MapInput = Parameters<typeof toRows>[0]
type NodeInput = MapInput['nodes'][number]
type TestNode = NodeInput & { segments: unknown[] }
const legacyNode = (id: string, status: string, more: Partial<TestNode> = {}): TestNode =>
  ({ id, kind: 'run', status, segments: [], ...more })
const node = (id: string, status: string, more: Partial<TestNode> = {}): TestNode => {
  const n = legacyNode(id, status, more)
  return { ...n, phase: n.phase ?? phaseOf(n) }
}
const mapOf = (pace: NonNullable<MapInput['pace']>, ...nodes: NodeInput[]): MapInput => ({ pace, nodes })
const MAP = mapOf(
  'fast',
  node('build', 'succeeded', { summary: 'exit 0\nbuilt 12 files', segments: [{ summary: 'exit 0\nbuilt 12 files' }] }),
  node('test', 'running'),
  node('review', 'ready', { kind: 'agent', text: 'Read the summaries', route: { kind: 'lead' }, owner: 'lead agent' }),
)

const ran = (exitCode: number, stdout: string, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

type On = Parameters<Parameters<typeof test>[1]>[1]
type Rec = { id: string; dir: string; graph?: string }
const FILE = '/state/mshr/sessions/s1.json'

/**
 * 가짜 msh. msh가 실제로 돌면 세션의 마지막 호출을 스스로 적는다 (packages/cli/src/trace.ts):
 * 테스트는 ran()으로 "msh가 이 대상에서 돌았다"를 흉내 낸다. 셸 명령 글은 패널이 해석하지 않는다.
 * map: 그 대상의 msh map --json 응답.
 */
function fakeMsh(
  on: On,
  opts: { map?: (argv: readonly string[]) => unknown; project?: { path: string; graph?: string } | null; last?: () => unknown; onOpen?: () => void } = {},
) {
  const host = {
    call: null as Rec | null,
    n: 0,
    lookups: 0,
    envs: [] as (Record<string, string> | undefined)[],
    reads: [] as { argv: readonly string[]; cwd?: string }[],
    ran(dir: string, graph?: string) {
      host.call = { id: `c${++host.n}`, dir, ...(graph ? { graph } : {}) }
    },
  }
  // msh가 기록하면 기록 파일이 바뀐다: 패널은 이 파일의 stat이 바뀌었을 때만 msh last를 부른다.
  on('fs.stat', (_, e) => {
    if (e.path === FILE && host.call) return { value: { kind: 'file', size: 1, mtimeMs: host.n, isLink: false } }
    return { deny: `stat ${e.path} failed: ENOENT` }
  })
  on('process.run', async (_, e) => {
    host.envs.push(e.init?.env as Record<string, string> | undefined)
    if (e.argv.includes('last')) {
      host.lookups++
      const answer = (await opts.last?.()) ?? { call: host.call, project: opts.project ?? null }
      return ran(0, JSON.stringify({ file: FILE, ...(answer as object) }))
    }
    host.reads.push({ argv: e.argv, cwd: e.init?.cwd })
    const answer = await (opts.map ?? (() => MAP))(e.argv)
    return typeof answer === 'string' ? ran(2, '', answer) : ran(0, JSON.stringify(answer))
  })
  on('ui.open', () => (opts.onOpen?.(), { value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('tool.call', () => ({ result: {} }))
  return host
}

test('the pane shows each node once msh runs, on every surface', async ($, on) => {
  mock.clock(on)
  const msh = fakeMsh(on)
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh run && msh wait' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toBe('3 nodes: 1 done, 1 running, 1 waiting for you')
    expect((await ui.find({ type: 'Text', text: /review/ }))?.text).toContain('your turn')
    expect(await ui.find({ type: 'Text', text: /built 12 files/ })).toBeDefined()
    await ui.unmount()
  }
})

test('the pane moves only when msh actually ran, wherever it ran from', async ($, on) => {
  mock.clock(on)
  let opened = 0
  const msh = fakeMsh(on, { onOpen: () => (opened += 1) })
  await $.tool.call({ tool: 'Bash', command: 'ls -la' }) // 첫 호출: 기록 파일을 알아 둔다
  const lookups = msh.lookups
  // git grep msh, false && msh -g x status …: msh가 그래프를 다루지 않았으면 기록 파일이 그대로다 → msh도 부르지 않는다
  await $.tool.call({ tool: 'Bash', command: 'git grep msh; false && msh -g x status' })
  expect([opened, msh.lookups, msh.reads.length]).toEqual([0, lookups, 0])
  // 명령 글에 msh가 없어도(스크립트 안에서 돌았다) 기록이 바뀌었으면 따라간다
  msh.ran('/proj', 'api')
  await $.tool.call({ tool: 'Bash', command: './build.sh' })
  expect(opened).toBe(1)
  expect(msh.reads[0]!.argv.slice(1)).toEqual(['-C', '/proj', '-g', 'api', 'map', '--json'])
})

test('reads the pane makes for itself never write the session record', async ($, on) => {
  const clock = mock.clock(on)
  const msh = fakeMsh(on)
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh run' })
  await clock.advance(2000)
  expect(msh.envs.length).toBeGreaterThan(2)
  for (const env of msh.envs) expect(env?.MSHR_NO_TRACE).toBe('1')
})

test('a late lookup from a parallel Bash call does not move the pane back', async ($, on) => {
  mock.clock(on)
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  let started = () => {}
  const aLooking = new Promise<void>(r => (started = r))
  let n = 0
  const msh = fakeMsh(on, {
    last: async () => {
      if (++n !== 1) return undefined
      const a = { call: { id: 'a', dir: '/proj', graph: 'a' }, project: null }
      started()
      await gate // A의 조회 응답이 B보다 늦게 온다
      return a
    },
  })
  msh.ran('/proj', 'a')
  const first = $.tool.call({ tool: 'Bash', command: 'msh -g a status' })
  await aLooking
  msh.ran('/proj', 'b')
  await $.tool.call({ tool: 'Bash', command: 'msh -g b status' })
  release()
  await first
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph b')
  await ui.unmount()
})

test('without a graph the pane says so', async ($, on) => {
  mock.clock(on)
  const msh = fakeMsh(on, { map: () => 'msh: no graph: msh plan first' })
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh status' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /No msh graph/ }))?.text).toBe('No msh graph here yet.')
  expect((await ui.find({ type: 'Text', text: /no graph/ }))?.text).toContain('msh plan')
  await ui.unmount()
})

test('the pane reads the project and graph msh ran in, named explicitly', async ($, on) => {
  const clock = mock.clock(on)
  const msh = fakeMsh(on)
  msh.ran('/work/B', 'build') // (cd ../B && msh -g build run) 같은 것: 셸이 무엇을 했든 msh가 적은 그대로
  await $.tool.call({ tool: 'Bash', command: '(cd ../B && msh -g build run)' })
  await clock.advance(2000)
  expect(msh.reads.length).toBeGreaterThan(1)
  // -C로 명시한다: Claude가 물려받은 MSHR_ROOT·MSHR_GRAPH가 덮지 못한다. 기본 그래프는 -g main.
  for (const r of msh.reads) expect([r.cwd, ...r.argv.slice(1, 5)]).toEqual(['/work/B', '-C', '/work/B', '-g', 'build'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph build')
  await ui.unmount()
})

test('the pane reads as often as msh says (the same pace as the map view), and stops on errors', () => {
  const b = (pace?: 'fast' | 'slow' | 'stop') => ({ at: 0, cwd: '/a', nodes: [], ...(pace ? { pace } : {}) })
  expect([pace(b('fast')), pace(b('slow')), pace(b('stop')), pace(b())]).toEqual(['fast', 'slow', 'stop', 'stop'])
  expect(pace({ ...b('fast'), error: 'x' })).toBe('stop')
})

test('only the latest read changes the pane', () => {
  const f = new Follow()
  f.choose({ dir: '/p', graph: 'a' })
  const a = f.ticket()
  f.choose({ dir: '/p', graph: 'a' }) // 같은 대상: 그대로 유효
  expect(f.current(a)).toBe(true)
  const again = f.ticket() // 같은 대상을 다시 읽으면 앞 조회는 낡는다
  expect([f.current(a), f.current(again)]).toEqual([false, true])
  f.choose({ dir: '/q', graph: 'a' }) // 그래프 이름이 같아도 폴더가 다르면 다른 대상
  expect(f.current(again)).toBe(false)
  expect(f.ticket()).toMatchObject({ dir: '/q', graph: 'a' })
  // 되살리기는 시작한 뒤 누가 고르면 버려진다
  const g = new Follow()
  const r = g.restore()
  g.choose({ dir: '/p', graph: 'b' })
  r.offer({ dir: '/p', graph: 'a' })
  expect(g.target).toEqual({ dir: '/p', graph: 'b' })
  const h = new Follow()
  h.restore().offer({ dir: '/p', graph: 'a' })
  expect(h.target).toEqual({ dir: '/p', graph: 'a' })
})

test('a new session reopens the graph last used in the nearest project', async ($, on) => {
  mock.clock(on)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const msh = fakeMsh(on, { project: { path: '/proj', graph: 'build' } })
  await $.session.start({ source: 'startup', cwd: '/proj' } as never)
  expect(msh.reads.length).toBeGreaterThan(0)
  expect(msh.reads[0]!.argv.slice(1, 5)).toEqual(['-C', '/proj', '-g', 'build'])
})

test('a late answer for the previous graph does not replace the current one', async ($, on) => {
  mock.clock(on)
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  let started = () => {}
  const aStarted = new Promise<void>(r => (started = r))
  const msh = fakeMsh(on, { map: async argv => {
    if (argv.includes('a')) {
      started()
      await gate // a의 조회는 b가 끝난 뒤에 온다
      return mapOf('stop', node('old', 'succeeded'))
    }
    return MAP
  } })
  msh.ran('/proj', 'a')
  const first = $.tool.call({ tool: 'Bash', command: 'msh -g a status' })
  await aStarted
  msh.ran('/proj', 'b')
  await $.tool.call({ tool: 'Bash', command: 'msh -g b status' })
  release()
  await first
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph b')
  expect(await ui.find({ type: 'Text', text: /old/ })).toBeUndefined()
  await ui.unmount()
})

test('a late answer for an earlier read of the same graph does not undo a re-run', async ($, on) => {
  const clock = mock.clock(on)
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  let n = 0
  let started = () => {}
  const firstStarted = new Promise<void>(r => (started = r))
  const msh = fakeMsh(on, { map: async () => {
    // 첫 조회(지난 실행: 다 끝남)는 다시 실행한 뒤의 조회(running)보다 늦게 온다
    if (++n === 1) {
      started()
      await gate
      return mapOf('stop', node('build', 'succeeded'), node('test', 'succeeded'), node('review', 'succeeded'))
    }
    return MAP
  } })
  msh.ran('/proj')
  const first = $.tool.call({ tool: 'Bash', command: 'msh status' })
  await firstStarted
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh run' })
  release()
  await first
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('1 running')
  await ui.unmount()
  // 갱신도 멈추지 않았다
  const before = n
  await clock.advance(2_000)
  await clock.advance(2_000)
  expect(n).toBeGreaterThan(before)
})

test('a graph chosen while /mshr-pane restores wins over the restored one', async ($, on) => {
  mock.clock(on)
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  let started = () => {}
  const restoring = new Promise<void>(r => (started = r))
  // 복원이 최근 기록(a)을 읽는 사이 에이전트가 b에서 msh를 돌린다
  let first = true
  const msh = fakeMsh(on, {
    last: async () => {
      if (!first) return undefined
      first = false
      started()
      await gate
      return { call: null, project: { path: '/proj', graph: 'a' } }
    },
  })
  const opening = $.command.run({ command: 'mshr-pane', args: '' } as never)
  await restoring
  msh.ran('/proj', 'b')
  await $.tool.call({ tool: 'Bash', command: 'msh -g b status' })
  release()
  await opening
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph b')
  expect(msh.reads.some(r => r.argv.includes('a'))).toBe(false)
  await ui.unmount()
})

test('the pane keeps checking now and then while a teammate holds the last node', async ($, on) => {
  const clock = mock.clock(on)
  let state = mapOf('slow', node('review', 'ready', { kind: 'agent', route: { kind: 'role' }, owner: 'role qa' }))
  const msh = fakeMsh(on, { map: () => state })
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh run' })
  await clock.advance(2000) // 첫 틱: 기다리는 노드뿐이라 느리게 읽기로 바뀐다
  const before = msh.reads.length
  state = mapOf('stop', node('review', 'succeeded', { kind: 'agent' })) // 다른 세션의 팀원이 끝냈다
  await clock.advance(10_000)
  expect(msh.reads.length).toBeGreaterThan(before)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^\d+ nodes?\b/ }))?.text).toBe('1 node: 1 done')
  await ui.unmount()
})

test('only nodes routed to the lead say "your turn"', async ($, on) => {
  mock.clock(on)
  const agent = (id: string, status: string, route: NonNullable<NodeRow['route']>, owner: string, more: Partial<TestNode> = {}) => node(id, status, { kind: 'agent', route: { kind: route }, owner, ...more })
  const map = mapOf(
    'fast',
    agent('mine', 'ready', 'lead', 'lead agent'),
    agent('qa', 'ready', 'role', 'role qa'),
    agent('bg', 'ready', 'headless', 'claude'),
    agent('be', 'claimed', 'team', 'team users/backend', { claimedBy: 'u-be' }),
  )
  const msh = fakeMsh(on, { map: () => map })
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh status' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toBe('4 nodes: 1 running, 1 waiting for you, 1 waiting for members')
  expect((await ui.find({ type: 'Text', text: /\bmine\s/ }))?.text).toContain('your turn')
  expect((await ui.find({ type: 'Text', text: /\bqa\s/ }))?.text).toContain('waiting for role qa')
  expect((await ui.find({ type: 'Text', text: /\bbg\s/ }))?.text).toContain('queued')
  expect((await ui.find({ type: 'Text', text: /\bbe\s/ }))?.text).toContain('working · u-be')
  await ui.unmount()
})

test("does not put a past attempt's summary on a node that runs again", () => {
  // 성공했던 노드를 다시 시작: 지난 시도의 요약은 구간에 남아 있지만 지금 실행의 것이 아니다
  const rows = toRows(mapOf('fast', node('test', 'running', { segments: [{ summary: 'all passed', status: 'succeeded' }, { status: 'running' }] })))
  expect(rows[0]!.line).toBeUndefined()
})

test('reads each node phase from msh map --json, the same one the map view and pace use', async ($, on) => {
  mock.clock(on)
  // msh map --json은 core의 phaseOf로 정한 phase를 노드마다 싣는다
  const map = mapOf(
    'slow',
    node('mine', 'ready', { kind: 'agent', route: { kind: 'lead' }, owner: 'lead agent', phase: 'lead' }),
    node('qa', 'ready', { kind: 'agent', route: { kind: 'lead' }, owner: 'role qa', phase: 'member' }),
    node('gate', 'skipped', { phase: 'done' }),
    node('bg', 'ready', { phase: 'queued' }),
    node('later', 'pending', { phase: 'pending' }),
  )
  expect(toRows(map).map(r => r.phase)).toEqual(['lead', 'member', 'done', 'queued', 'pending'])
  const msh = fakeMsh(on, { map: () => map })
  msh.ran('/proj')
  await $.tool.call({ tool: 'Bash', command: 'msh status' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /^\d+ nodes?\b/ }))?.text).toBe('5 nodes: 1 done, 1 waiting for you, 1 waiting for members')
  expect((await ui.find({ type: 'Text', text: /\bmine\s/ }))?.text).toContain('your turn')
  expect((await ui.find({ type: 'Text', text: /\bqa\s/ }))?.text).toContain('waiting for role qa')
  expect((await ui.find({ type: 'Text', text: /\bgate\s/ }))?.text).toContain('skipped')
  expect((await ui.find({ type: 'Text', text: /\bbg\s/ }))?.text).toContain('queued')
  await ui.unmount()
})

test('without a phase from msh, the pane falls back to the same rules as core', () => {
  // 예전 msh의 응답: phase가 없다
  const node = legacyNode
  const agent = (id: string, status: string, more: Partial<TestNode> = {}) => node(id, status, { kind: 'agent', ...more })
  const rows = toRows(mapOf(
    'fast',
    agent('nobody', 'ready'),
    agent('mine', 'ready', { route: { kind: 'lead' } }),
    agent('team', 'ready', { route: { kind: 'team' }, owner: 'team a' }),
    agent('bg', 'ready', { route: { kind: 'headless' } }),
    node('cmd', 'ready'),
    agent('held', 'claimed', { route: { kind: 'team' }, claimedBy: 'u-a' }),
    node('gate', 'skipped'),
    node('bad', 'failed'),
    node('stuck', 'blocked'),
    node('later', 'pending'),
    node('gone', 'removed'),
  ))
  expect(Object.fromEntries(rows.map(r => [r.id, r.phase]))).toEqual({
    nobody: 'member',
    mine: 'lead',
    team: 'member',
    bg: 'queued',
    cmd: 'queued',
    held: 'working',
    gate: 'done',
    bad: 'failed',
    stuck: 'blocked',
    later: 'pending',
  })
  // 담당이 없는 대기 노드는 리드 몫이 아니다 (core와 지도 화면처럼 멤버를 기다린다)
  expect(stateText(rows[0]!)).toBe('waiting for members')
  expect(stateText(rows[2]!)).toBe('waiting for team a')
  expect(stateText(rows[5]!)).toBe('working · u-a')
  expect(headline(rows)).toBe('10 nodes: 1 done, 1 running, 1 waiting for you, 2 waiting for members, 1 failed, 1 blocked')
})

test('each row shows the line that matters: the end of a command output, the start of a report', () => {
  const rows = toRows(mapOf(
    'stop',
    node('test', 'succeeded', { summary: 'exit 0\nbuilding\n3 passed' }),
    node('impl', 'cached', { kind: 'agent', text: 'Fix it', summary: 'Fixed the parser.\n- changed a.js' }),
    node('docs', 'failed', { kind: 'agent', text: 'Write docs', summary: 'FAILED: SPEC.md is missing\ntried' }),
    node('review', 'pending', { kind: 'agent', text: 'Review the change\nCheck the tests' }),
  ))
  expect(rows.map(r => r.line)).toEqual(['3 passed', 'Fixed the parser.', 'FAILED: SPEC.md is missing', 'Review the change'])
})
