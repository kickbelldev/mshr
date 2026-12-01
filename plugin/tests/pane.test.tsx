import { expect, mock, test } from 'claude-code/testing'

import { Follow, projectFor } from '../hooks/follow'
import { callsMsh, graphOf } from '../hooks/pane'
import { mshCall } from '../hooks/shell'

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

const STATUS = {
  nodes: {
    build: { status: 'succeeded', exitCode: 0, summary: 'exit 0\nbuilt 12 files' },
    test: { status: 'running' },
    review: { status: 'ready' },
  },
}
const GRAPH = {
  graph: {
    version: 1,
    nodes: {
      build: { run: 'pnpm build' },
      test: { run: 'pnpm test', needs: ['build'] },
      review: { agent: 'Read the summaries', needs: ['test'] },
    },
  },
}

const ran = (exitCode: number, stdout: string, stderr = '') => ({
  value: { exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

test('the pane shows each node once msh runs, on every surface', async ($, on) => {
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('process.run', (_, e) => ran(0, JSON.stringify(e.argv.includes('status') ? STATUS : GRAPH)))
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'msh run && msh wait' })

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toBe(
      '3 nodes: 1 done, 1 running, 1 waiting for you',
    )
    expect((await ui.find({ type: 'Text', text: /review/ }))?.text).toContain('your turn')
    expect(await ui.find({ type: 'Text', text: /built 12 files/ })).toBeDefined()
    await ui.unmount()
  }
})

test('a Bash call without msh leaves the pane alone', async ($, on) => {
  mock.clock(on)
  let opened = 0
  on('ui.open', () => ((opened += 1), { value: { isPlaced: true } }))
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'ls -la' })
  expect(opened).toBe(0)
})

test('without a graph the pane says so', async ($, on) => {
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('process.run', () => ran(2, '', 'msh: no .mshr/ found. run `msh plan <file>` first'))
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'msh status' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /No msh graph/ }))?.text).toBe('No msh graph here yet.')
  expect((await ui.find({ type: 'Text', text: /no \.mshr/ }))?.text).toContain('msh plan')
  await ui.unmount()
})

test('the pane keeps reading the named graph the agent used', async ($, on) => {
  mock.clock(on)
  const calls: (readonly string[])[] = []
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('process.run', (_, e) => (calls.push(e.argv), ran(0, JSON.stringify(e.argv.includes('status') ? STATUS : GRAPH))))
  on('tool.call', () => ({ result: {} }))

  await $.tool.call({ tool: 'Bash', command: 'msh -g build run' })
  expect(calls.length).toBeGreaterThan(0)
  for (const argv of calls) expect(argv.slice(1, 3)).toEqual(['-g', 'build'])
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph build')
  await ui.unmount()
})

test('the graph comes from the last msh call only', () => {
  expect(graphOf('msh -g a run && msh -g b status')).toBe('b')
  expect(graphOf("rg -g '*.ts' foo; msh status")).toBeUndefined()
  expect(graphOf('MSHR_GRAPH=api msh run')).toBe('api')
  expect(graphOf('cd x && ./bin/msh --graph=build wait')).toBe('build')
  expect(graphOf("msh done review --summary 'rg -g README.md found it'")).toBeUndefined()
  expect(graphOf('msh done r --summary "a; msh -g x run"')).toBeUndefined()
  expect(graphOf("msh -g 'my graph' status")).toBe('my graph')
  expect(callsMsh('git grep "use msh run"')).toBe(false)
  expect(callsMsh('npx @mshr/cli status')).toBe(true)
})

test('only real msh calls count, with the graph of the last one', () => {
  const cases: [string, string | undefined, string | undefined][] = [
    // [셸 명령, 그래프, 명령] — 호출이 아니면 명령도 undefined
    ['msh run && msh wait', undefined, 'wait'],
    ['msh -g a run && msh -g b status', 'b', 'status'],
    ['git grep msh', undefined, undefined],
    ['git grep "use msh run"', undefined, undefined],
    ["rg -g '*.ts' foo; msh status", undefined, 'status'],
    ["msh done review --summary 'rg -g README.md found it'", undefined, 'done'],
    ['MSHR_GRAPH=api msh run', 'api', 'run'],
    ['cd x && ./bin/msh --graph=build wait', 'build', 'wait'],
    ["msh -g 'my graph' status", 'my graph', 'status'],
    ['npx -y @mshr/cli -g x run', 'x', 'run'],
    ['msh run -g late', 'late', 'run'],
    ['echo msh', undefined, undefined],
    ['(msh status)', undefined, 'status'],
    ['x=$(msh status --json)', undefined, 'status'],
    ['cat msh.log | grep run', undefined, undefined],
    ['/Users/me/.claude/plugins/mshr/bin/msh -g q next', 'q', 'next'],
    ['pnpm exec msh status', undefined, 'status'],
    ['msh --version', undefined, undefined],
    ['msh -g b run && msh skill', 'b', 'run'],
    ["cat <<'DOC' > notes.md\nexample: msh -g wrong run\nDOC\nmsh status", undefined, 'status'],
    ['cat <<DOC | msh -g h plan -\nversion: 1\nDOC', 'h', 'plan'],
    ["cat <<-'EOF'\n\tmsh -g wrong run\n\tEOF", undefined, undefined],
  ]
  for (const [command, graph, name] of cases) {
    const call = mshCall(command)
    expect([command, call?.graph, call?.command]).toEqual([command, graph, name])
  }
  expect(callsMsh('git grep msh')).toBe(false)
  expect(graphOf('msh -g b run')).toBe('b')
})

test('a graph switch makes reads started before it stale', () => {
  const f = new Follow()
  f.choose('a')
  const a = f.ticket()
  f.choose('a') // 같은 그래프: 그대로 유효
  expect(f.current(a)).toBe(true)
  f.choose('b')
  expect(f.current(a)).toBe(false)
  expect(f.ticket()).toMatchObject({ graph: 'b' })
  // 되살리기는 시작한 뒤 누가 고르면 버려진다
  const g = new Follow()
  const r = g.restore()
  g.choose('b')
  r.offer('a')
  expect(g.graph).toBe('b')
  const h = new Follow()
  h.restore().offer('a')
  expect(h.graph).toBe('a')
  expect(projectFor('/p/sub', [{ path: '/p', graph: 'g' }, { path: '/p/sub', graph: 'h' }, { path: '/q' }])?.graph).toBe('h')
  expect(projectFor('/pp', [{ path: '/p' }])).toBeUndefined()
})

test('a new session reopens the graph last used in the project', async ($, on) => {
  mock.clock(on)
  const calls: (readonly string[])[] = []
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('process.run', (_, e) => {
    calls.push(e.argv)
    if (e.argv.includes('projects')) return ran(0, JSON.stringify({ projects: [{ path: '/proj', graph: 'build', at: 1 }] }))
    return ran(0, JSON.stringify(e.argv.includes('status') ? STATUS : GRAPH))
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))

  await $.session.start({ source: 'startup', cwd: '/proj' } as never)
  const reads = calls.filter(a => a.includes('status'))
  expect(reads.length).toBeGreaterThan(0)
  expect(reads[0]!.slice(1, 3)).toEqual(['-g', 'build'])
})

test('a late answer for the previous graph does not replace the current one', async ($, on) => {
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('tool.call', () => ({ result: {} }))
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  on('process.run', async (_, e) => {
    // a의 조회는 b가 끝난 뒤에 온다
    if (e.argv.includes('a')) await gate
    const st = e.argv.includes('a') ? { nodes: { old: { status: 'succeeded' } } } : STATUS
    return ran(0, JSON.stringify(e.argv.includes('status') ? st : GRAPH))
  })

  const first = $.tool.call({ tool: 'Bash', command: 'msh -g a status' })
  await $.tool.call({ tool: 'Bash', command: 'msh -g b status' })
  release()
  await first
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph b')
  expect(await ui.find({ type: 'Text', text: /old/ })).toBeUndefined()
  await ui.unmount()
})

test('a graph chosen while /mshr-pane restores wins over the restored one', async ($, on) => {
  mock.clock(on)
  const reads: (readonly string[])[] = []
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('tool.call', () => ({ result: {} }))
  let checking = true
  let started = () => {}
  const checkStarted = new Promise<void>(r => (started = r))
  on('process.run', async (_, e) => {
    if (e.argv.includes('projects')) return ran(0, JSON.stringify({ projects: [{ path: '/proj', graph: 'a', at: 1 }] }))
    if (checking && e.argv.includes('a')) {
      checking = false
      started()
      await gate // 복원이 a가 아직 있는지 확인하는 사이 사용자가 b를 고른다
      return ran(0, JSON.stringify(STATUS))
    }
    reads.push(e.argv)
    return ran(0, JSON.stringify(e.argv.includes('status') ? STATUS : GRAPH))
  })

  const opening = $.command.run({ command: 'mshr-pane', args: '' } as never)
  await checkStarted
  await $.tool.call({ tool: 'Bash', command: 'msh -g b status' })
  release()
  await opening
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('graph b')
  expect(reads.some(a => a.includes('a'))).toBe(false)
  await ui.unmount()
})
