import { expect, mock, test } from 'claude-code/testing'

import { Follow, projectFor } from '../hooks/follow'
import { pace } from '../hooks/pane'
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

test('only real msh calls count, with the folder and graph of the last one', () => {
  // [셸 명령, 명령, 그래프, 폴더] — 세션 폴더는 /a. 호출이 아니면 명령이 undefined
  const cases: [string, string?, string?, string?][] = [
    ['msh run && msh wait', 'wait', undefined, '/a'],
    // b가 돌지 않았으면(a가 실패) a가 마지막이다: 대상이 다르면 모른다
    ['msh -g a run && msh -g b status', 'status', undefined, undefined],
    ['msh -g a plan - && msh -g a run', 'run', 'a', '/a'],
    ['git grep msh'],
    ['git grep "use msh run"'],
    ['echo msh'],
    ['cat msh.log | grep run'],
    ['msh --version'],
    ['msh skill'],
    ["rg -g '*.ts' foo; msh status", 'status', undefined, '/a'],
    ["msh done review --summary 'rg -g README.md found it'", 'done', undefined, '/a'],
    ['msh done r --summary "a; msh -g x run"', 'done', undefined, '/a'],
    ['MSHR_GRAPH=api msh run', 'run', 'api', '/a'],
    ["msh -g 'my graph' status", 'status', 'my graph', '/a'],
    ['npx -y @mshr/cli -g x run', 'run', 'x', '/a'],
    ['msh run -g late', 'run', 'late', '/a'],
    ['/Users/me/.claude/plugins/mshr/bin/msh -g q next', 'next', 'q', '/a'],
    ['pnpm exec msh status', 'status', undefined, '/a'],
    ['msh -g b run && msh skill', 'run', 'b', '/a'],
    // 폴더: cd, 서브셸, $( ), MSHR_ROOT
    ['cd x && ./bin/msh --graph=build wait', 'wait', 'build', '/a/x'],
    ['(cd ../B && msh -g build run)', 'run', 'build', '/B'],
    ['(cd ../B && msh -g build run); msh status', 'status', undefined, '/a'],
    ['x=$(cd /p && msh status --json)', 'status', undefined, '/p'],
    ['cd /p; cd sub; msh run', 'run', undefined, '/p/sub'],
    ['MSHR_ROOT=/r msh status', 'status', undefined, '/r'],
    ['cd "$PROJ" && msh run', 'run', undefined, undefined],
    ['cd ~/proj && msh run', 'run', undefined, undefined],
    // heredoc 본문은 명령이 아니다
    ["cat <<'DOC' > notes.md\nexample: msh -g wrong run\nDOC\nmsh status", 'status', undefined, '/a'],
    ['cat <<DOC | msh -g h plan -\nversion: 1\nDOC', 'plan', 'h', '/a'],
    ["cat <<-'EOF'\n\tmsh -g wrong run\n\tEOF"],
    // <<는 줄 전체가 종료자일 때만 끝난다: '  EOF'는 본문이다
    ['cat <<EOF\n  EOF\nmsh -g demo run\nEOF\nmsh status', 'status', undefined, '/a'],
    ['cat <<EOF\n  EOF\nmsh -g demo run\nEOF'],
    // || 뒤는 돌았는지 모른다: 대상을 비운다 (패널은 보던 것을 지킨다)
    ['msh -g build status || msh -g fallback status', 'status', undefined, undefined],
    ['msh -g build run || true', 'run', 'build', '/a'],
    ['false || msh -g x run; msh -g y status', 'status', 'y', '/a'],
    ['(msh -g a run || msh -g b run); msh status', 'status', undefined, '/a'],
    ['msh -g a run | tee log', 'run', 'a', '/a'],
    // || 뒤의 cd도 돌았는지 모른다: ; 뒤에서도 폴더는 모른다
    ['true || cd /tmp; msh status', 'status', undefined, undefined],
    ['cd /p || cd /q; msh status', 'status', undefined, undefined],
    ['cd /p || exit 1; msh status', 'status', undefined, '/p'],
    ['(true || cd /tmp); msh status', 'status', undefined, '/a'],
    // 파이프의 각 명령은 서브셸: 그 안의 cd는 밖을 바꾸지 않는다
    ['cd /tmp | true; msh status', 'status', undefined, '/a'],
    // &&도 같은 규칙: 앞이 실패하면 돌지 않는다
    ['false && cd /tmp; msh status', 'status', undefined, undefined],
    ['false && cd /tmp && msh status', 'status', undefined, '/tmp'],
    ['test -d .mshr && msh status', 'status', undefined, '/a'],
    ['false && (cd /x; msh run)', 'run', undefined, '/x'],
    ['msh -g a run; false && msh -g b status', 'status', undefined, undefined],
    // 내보낸 변수와 pushd/popd도 뒤의 명령에 남는다
    ['export MSHR_GRAPH=api; msh run', 'run', 'api', '/a'],
    ['export MSHR_GRAPH=api; unset MSHR_GRAPH; msh run', 'run', undefined, '/a'],
    ['false && export MSHR_GRAPH=api; msh run', 'run', undefined, undefined],
    ['MSHR_GRAPH="$G" msh run', 'run', undefined, undefined],
    ['export MSHR_ROOT=/r; msh status', 'status', undefined, '/r'],
    ['pushd /p; popd; msh status', 'status', undefined, '/a'],
    ['pushd /p && msh status', 'status', undefined, '/p'],
    ['popd; msh status', 'status', undefined, undefined],
  ]
  for (const [command, name, graph, dir] of cases) {
    const call = mshCall(command, '/a')
    expect([command, call?.command, call?.target?.graph, call?.target?.dir]).toEqual([command, name, graph, dir])
  }
})

test('the pane reads often while nodes run, now and then while they wait, and stops when done', () => {
  const b = (...st: [string, 'run' | 'agent'][]) => ({ at: 0, cwd: '/a', nodes: st.map(([status, kind], i) => ({ id: `n${i}`, kind, status })) })
  expect(pace(b(['running', 'run'], ['pending', 'run']))).toBe('fast')
  expect(pace(b(['ready', 'run']))).toBe('fast')
  expect(pace({ at: 0, cwd: '/a', nodes: [{ id: 'h', kind: 'agent', status: 'ready', route: 'headless' }] })).toBe('fast')
  expect(pace(b(['ready', 'agent'], ['pending', 'run']))).toBe('slow') // 팀원·다른 세션이 가져갈 수 있다
  expect(pace(b(['succeeded', 'run'], ['failed', 'agent']))).toBe('stop')
  expect(pace({ ...b(['running', 'run']), error: 'x' })).toBe('stop')
})

test('a graph switch makes reads started before it stale', () => {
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

test('a late answer for an earlier read of the same graph does not undo a re-run', async ($, on) => {
  const clock = mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('tool.call', () => ({ result: {} }))
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  let statusReads = 0
  on('process.run', async (_, e) => {
    if (!e.argv.includes('status')) return ran(0, JSON.stringify(GRAPH))
    statusReads++
    // 첫 조회(지난 실행: 다 끝남)는 다시 실행한 뒤의 조회(running)보다 늦게 온다
    if (statusReads === 1) {
      await gate
      return ran(0, JSON.stringify({ nodes: { build: { status: 'succeeded' }, test: { status: 'succeeded' }, review: { status: 'succeeded' } } }))
    }
    return ran(0, JSON.stringify(STATUS))
  })

  const first = $.tool.call({ tool: 'Bash', command: 'msh status' })
  await $.tool.call({ tool: 'Bash', command: 'msh run' })
  release()
  await first
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toContain('1 running')
  await ui.unmount()
  // 갱신도 멈추지 않았다
  const before = statusReads
  await clock.advance(2_000)
  await clock.advance(2_000)
  expect(statusReads).toBeGreaterThan(before)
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

test('the pane reads the project the msh call ran in', async ($, on) => {
  mock.clock(on)
  const where: (string | undefined)[] = []
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/work/A' }))
  on('tool.call', () => ({ result: {} }))
  on('process.run', (_, e) => (where.push(e.init?.cwd), ran(0, JSON.stringify(e.argv.includes('status') ? STATUS : GRAPH))))

  await $.tool.call({ tool: 'Bash', command: '(cd ../B && msh -g build run)' })
  expect(where.length).toBeGreaterThan(0)
  expect(new Set(where)).toEqual(new Set(['/work/B']))
})

test('the pane keeps checking now and then while a teammate holds the last node', async ($, on) => {
  const clock = mock.clock(on)
  let state: Record<string, { status: string }> = { review: { status: 'ready' } }
  let reads = 0
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('tool.call', () => ({ result: {} }))
  on('process.run', (_, e) => {
    if (e.argv.includes('status')) reads++
    return ran(0, JSON.stringify(e.argv.includes('status') ? { nodes: state } : GRAPH))
  })

  await $.tool.call({ tool: 'Bash', command: 'msh run' })
  await clock.advance(2000) // 첫 틱: 기다리는 노드뿐이라 느리게 읽기로 바뀐다
  const before = reads
  state = { review: { status: 'succeeded' } } // 다른 세션의 팀원이 끝냈다
  await clock.advance(10_000)
  expect(reads).toBeGreaterThan(before)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toBe('1 nodes: 1 done')
  await ui.unmount()
})

test('only nodes routed to the lead say "your turn"', async ($, on) => {
  mock.clock(on)
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('tool.call', () => ({ result: {} }))
  const status = {
    nodes: {
      mine: { status: 'ready', route: { kind: 'lead' }, owner: 'lead agent' },
      qa: { status: 'ready', route: { kind: 'role' }, owner: 'role qa' },
      bg: { status: 'ready', route: { kind: 'headless' }, owner: 'claude' },
      be: { status: 'claimed', route: { kind: 'team' }, owner: 'team users/backend', claimedBy: 'u-be' },
    },
  }
  on('process.run', (_, e) => ran(0, JSON.stringify(e.argv.includes('status') ? status : { graph: { nodes: {} } })))

  await $.tool.call({ tool: 'Bash', command: 'msh status' })
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /nodes/ }))?.text).toBe('4 nodes: 1 running, 1 waiting for you, 1 waiting for members')
  expect((await ui.find({ type: 'Text', text: /\bmine\s/ }))?.text).toContain('your turn')
  expect((await ui.find({ type: 'Text', text: /\bqa\s/ }))?.text).toContain('waiting for role qa')
  expect((await ui.find({ type: 'Text', text: /\bbg\s/ }))?.text).toContain('queued')
  expect((await ui.find({ type: 'Text', text: /\bbe\s/ }))?.text).toContain('working · u-be')
  await ui.unmount()
})
