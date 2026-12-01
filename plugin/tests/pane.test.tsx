import { expect, mock, test } from 'claude-code/testing'

import { callsMsh, graphOf } from '../hooks/pane'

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
