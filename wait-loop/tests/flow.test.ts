/**
 * wait-loop through the engine: Claude's own Bash calls counted per command,
 * the status line set at the third failure in a row, kept after Claude stops
 * and cleared when the next turn starts, and `/wait-loop on|off`. Each
 * command comes back in the shape Claude Code 2.1.319 and 2.1.346 gave live,
 * except ODD_SHAPES, which no session gave. Nothing is run, fetched or sent
 * to a model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

import { OFF_LINE, ON_LINE, USAGE } from '../hooks/loop'

/** Any control character, Unicode category Cc. */
const CONTROL = /\p{Cc}/u

const ROOT = '/repo'

/** A command that exited 0, as core answers it. */
const passed = (stdout = '') => ({
  result: { stdout, stderr: '', interrupted: false },
  text: stdout === '' ? '(Bash completed with no output)' : stdout,
})

/** A command that exited non-zero, as core answers it: an error, the exit code first. */
const failed = (code: number, output = '') => {
  const text = output === '' ? `Exit code ${code}` : `Exit code ${code}\n${output}`

  return { isError: true, result: `Error: ${text}`, text }
}

/** A call refused before it ran comes back as an error too, worded as Claude Code words it. */
const refused = (text: string) => ({ isError: true, result: `Error: ${text}`, text })

const USER_SAID_NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

/** How each command comes back, by its text. A command not listed exits 0. */
const ANSWERS: Record<string, unknown> = {
  'npm test': failed(1, 'FAIL tests/a.test.js'),
  'npm  test': failed(1, 'FAIL tests/a.test.js'),
  '  npm test ': failed(1, 'FAIL tests/a.test.js'),
  'npm run lint': failed(2),
  // Exit 1, which Claude Code does not mark as an error.
  'grep zzznomatch README.md': {
    result: { stdout: '', stderr: '', interrupted: false, returnCodeInterpretation: 'No matches found' },
    text: '(Bash completed with no output)',
  },
  // Interrupted while it ran, as bet-on-your-agent's tests have it: not an error, but not exit 0.
  'sleep 30': { result: { stdout: '', stderr: '', interrupted: true } },
  // Run in the background: still running when its call comes back.
  'npm run e2e': {
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bdyqblyy6' },
    text: 'Command running in background with ID: bdyqblyy6.',
  },
  'echo DENYME': { deny: 'denied for test' },
  'echo BLANKDENY': { deny: '' },
  'touch no.txt': refused(USER_SAID_NO),
  'cat /etc/hostname': refused('Permission to use Bash with command cat /etc/hostname has been denied.'),
  'echo BLOCKME': refused('PreToolUse:Bash hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n'),
  'echo JSONDENY': refused('PreToolUse:Bash hook error: Blocked by hook'),
}

/** Results of a shape the rules do not know. No session gave them; each decides nothing. */
const ODD_SHAPES: unknown[] = [
  { result: { stdout: '', stderr: '', interrupted: 'yes' } },
  { result: { stdout: '', stderr: '', interrupted: 1 } },
  { result: { stdout: '', stderr: '' } },
  { result: [] },
  { result: 5 },
  { result: null },
]

const LONG = `npx jest --runInBand ${'src/features/billing/'.repeat(4)}invoice.test.ts`

const engineBottom = (on: On, entries: Record<string, unknown> = {}) => {
  const data: Record<string, unknown> = { ...entries }
  const state = { answers: { ...ANSWERS } as Record<string, unknown>, failStore: false, failStatus: false }
  const said: (string | undefined)[] = []
  const logged: string[] = []
  const registered: unknown[] = []
  const reached: string[] = []
  on('session.root', () => ({ value: ROOT }))
  on('store.get', ($, e) => {
    if (state.failStore) throw new Error('EIO: store unreadable')

    return { value: data[e.key] }
  })
  on('store.set', ($, e) => {
    if (state.failStore) throw new Error('EROFS: store will not take the write')
    data[e.key] = e.value

    return { value: undefined }
  })
  on('ui.status', ($, e) => {
    if (state.failStatus) throw new Error('no status line to draw on')
    said.push(e.text)

    return { value: undefined }
  })
  on('ui.log', ($, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => {
    registered.push(e)

    return { value: { command: e.name } }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('tool.call', { tool: 'Bash' }, ($, e) => {
    reached.push(e.command)

    return (state.answers[e.command] ?? passed()) as never
  })

  /** What the status line shows now: the last thing set, or nothing. */
  const line = () => said.at(-1)

  return { data, state, said, logged, registered, reached, line }
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

const begin = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.start({ text: 'fix the build', turnId, ...(agentId === undefined ? {} : { agentId }) } as never)

const finish = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.complete({
    turnId,
    answer: 'done',
    durationMs: 60_000,
    isAborted: false,
    reason: 'answer',
    ...(agentId === undefined ? {} : { agentId }),
  } as never)

/** One Bash call, Claude's own unless an `agentId` says it is a subagent's. */
const bash = ($: Engine, command: string, extra: { agentId?: string; run_in_background?: boolean } = {}) =>
  $.tool.call({ tool: 'Bash', command, ...extra } as never)

/** Where a command was typed, as Claude Code stamps it on `command.run`: the terminal's width. */
const typedAt = (columns: unknown) => ({ isFullscreen: false, columns })

/** `/wait-loop <args>`, with no width unless one is given, as `claude plugin test` runs it. */
const toggle = async ($: Engine, args: string, presentation?: object): Promise<string> => {
  const result = await $.command.run({
    command: 'wait-loop',
    args,
    text: `/wait-loop ${args}`,
    ...(presentation === undefined ? {} : { presentation }),
  } as never)

  return typeof result === 'object' && result !== null && 'text' in result ? String(result.text) : String(result)
}

const times = async (n: number, run: () => Promise<unknown>) => {
  for (let at = 0; at < n; at += 1) await run()
}

test('/wait-loop is registered to answer mid-turn', async ($, on) => {
  const { registered } = engineBottom(on)
  await start($)
  expect(registered).toEqual([
    {
      name: 'wait-loop',
      description: 'Turn the repeated failing command report on or off',
      argumentHint: 'on|off',
      immediate: true,
    },
  ])
})

test('two failures show nothing; the third shows the line; the fourth counts 4', async ($, on) => {
  const { line, said } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(2, () => bash($, 'npm test'))
  expect(said.filter(one => one !== undefined)).toEqual([])
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 4× this turn')
})

test('the result goes back exactly as it came, and nothing is denied', async ($, on) => {
  const { reached } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  const results = []
  for (let at = 0; at < 5; at += 1) results.push(await bash($, 'npm test'))
  for (const one of results) expect(one).toEqual(ANSWERS['npm test'])
  expect(reached).toEqual(['npm test', 'npm test', 'npm test', 'npm test', 'npm test'])
})

test('a pass in between starts the count again, and a pass clears the line', async ($, on) => {
  const { line, state } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(2, () => bash($, 'npm test'))
  state.answers['npm test'] = passed('ok')
  await bash($, 'npm test')
  state.answers['npm test'] = failed(1)
  await times(2, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
  state.answers['npm test'] = passed('ok')
  await bash($, 'npm test')
  expect(line()).toBeUndefined()
})

test('different commands are not merged; whitespace-only differences are', async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await bash($, 'npm test')
  await bash($, 'npm run lint')
  await bash($, 'npm run lint')
  await bash($, 'npm  test')
  expect(line()).toBeUndefined()
  await bash($, '  npm test ')
  expect(line()).toBe('npm test failed 3× this turn')
})

test("grep's no match counts as a failure", async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'grep zzznomatch README.md'))
  // Cut to the 60 columns assumed until `/wait-loop` gives the width.
  expect(line()).toBe('grep zzznomatch… failed 3× this turn')
})

test('an interrupted command counts as a failure', async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'sleep 30'))
  expect(line()).toBe('sleep 30 failed 3× this turn')
})

test('a result of a shape the rules do not know neither counts nor starts the count again', async ($, on) => {
  const { line, state } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(2, () => bash($, 'npm test'))
  for (const shape of ODD_SHAPES) {
    state.answers['npm test'] = shape
    expect(await bash($, 'npm test')).toEqual(shape)
  }
  expect(line()).toBeUndefined()
  state.answers['npm test'] = failed(1)
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test('a refusal known only from its Error: result, with no text, never counts and leaves the count', async ($, on) => {
  const { line, state } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(2, () => bash($, 'npm test'))
  for (const said of [
    USER_SAID_NO,
    'Permission to use Bash with command npm test has been denied.',
    'PreToolUse:Bash hook error: Blocked by hook',
  ]) {
    state.answers['npm test'] = { isError: true, result: `Error: ${said}` }
    await times(2, () => bash($, 'npm test'))
  }
  expect(line()).toBeUndefined()
  state.answers['npm test'] = failed(1)
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test("a subagent's failing calls are not counted, and do not break Claude's own run", async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(5, () => bash($, 'npm test', { agentId: 'agent-1' }))
  expect(line()).toBeUndefined()
  await times(2, () => bash($, 'npm test'))
  await bash($, 'npm test', { agentId: 'agent-1' })
  expect(line()).toBeUndefined()
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test('denied and refused calls never count, and do not break a run', async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  for (const command of ['echo DENYME', 'echo BLANKDENY', 'touch no.txt', 'cat /etc/hostname', 'echo BLOCKME', 'echo JSONDENY']) {
    await times(4, () => bash($, command))
  }
  expect(line()).toBeUndefined()
})

test('a refused call between failures does not reset the count either', async ($, on) => {
  const { line, state } = engineBottom(on)
  state.answers['npm test'] = failed(1)
  await start($)
  await begin($, 'turn-1')
  await times(2, () => bash($, 'npm test'))
  state.answers['npm test'] = refused(USER_SAID_NO)
  await bash($, 'npm test')
  state.answers['npm test'] = failed(1)
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test('a background command is not counted', async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(4, () => bash($, 'npm run e2e', { run_in_background: true }))
  expect(line()).toBeUndefined()
})

test('a background run of a failing command neither counts nor starts the count again', async ($, on) => {
  const { line, state } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(2, () => bash($, 'npm test'))
  state.answers['npm test'] = ANSWERS['npm run e2e']
  await bash($, 'npm test', { run_in_background: true })
  expect(line()).toBeUndefined()
  state.answers['npm test'] = ANSWERS['npm test']
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test('the line stays up after Claude stops, and goes when the next turn starts; the count starts again', async ($, on) => {
  const { line, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  await finish($, 'turn-1')
  expect(line()).toBe('npm test failed 3× this turn')
  expect(logged).toEqual([])
  await begin($, 'turn-2')
  expect(line()).toBeUndefined()
  await times(2, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test("a subagent's turn neither resets the count nor clears the line", async ($, on) => {
  const { line } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  await begin($, 'sub-1', 'agent-1')
  await finish($, 'sub-1', 'agent-1')
  expect(line()).toBe('npm test failed 3× this turn')
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 4× this turn')
})

test('/wait-loop off clears the line and stops counting; on counts again from nothing', async ($, on) => {
  const { line, data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  expect(await toggle($, 'off')).toBe(OFF_LINE)
  expect(OFF_LINE).toBe('off · /wait-loop on to turn it back on')
  expect(line()).toBeUndefined()
  expect(data.disabled).toBe(true)
  await times(5, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
  expect(await toggle($, 'on')).toBe(ON_LINE)
  expect(ON_LINE).toBe('on · reports repeated failing commands')
  expect(data.disabled).toBe(false)
  await times(2, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 3× this turn')
})

test('off is remembered in the store across sessions', async ($, on) => {
  const { line } = engineBottom(on, { disabled: true })
  await start($)
  await begin($, 'turn-1')
  await times(4, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
})

test('a store that cannot be read or written is on, and counting goes on', async ($, on) => {
  const { line, state } = engineBottom(on)
  state.failStore = true
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  expect(line()).toBe('npm test failed 3× this turn')
  expect(await toggle($, 'off')).toBe(OFF_LINE)
  await times(3, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
})

test('a stored false is on, as /wait-loop on leaves it, in a new session too', async ($, on) => {
  const { line } = engineBottom(on, { disabled: false })
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  expect(line()).toBe('npm test failed 3× this turn')
})

test('a status line that cannot be drawn costs only the line: results, replies and the count go on', async ($, on) => {
  const { line, state, data, reached } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  state.failStatus = true
  for (let at = 0; at < 3; at += 1) expect(await bash($, 'npm test')).toEqual(ANSWERS['npm test'])
  expect(reached).toEqual(['npm test', 'npm test', 'npm test'])
  state.failStatus = false
  await bash($, 'npm test')
  expect(line()).toBe('npm test failed 4× this turn')
  state.failStatus = true
  expect(await toggle($, 'off')).toBe(OFF_LINE)
  expect(data.disabled).toBe(true)
})

test('anything but on or off gets the usage line and changes nothing', async ($, on) => {
  const { line, data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  for (const args of ['', 'toggle', 'on off']) expect(await toggle($, args)).toBe(USAGE)
  expect(line()).toBe('npm test failed 3× this turn')
  expect('disabled' in data).toBe(false)
})

test('until /wait-loop is typed, a long command is cut with … so the line fits 60 columns', async ($, on) => {
  const { line, state } = engineBottom(on)
  state.answers[LONG] = failed(1)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, LONG))
  expect(line()).toBe('npx jest --runIn… failed 3× this turn')
})

test('/wait-loop takes the width Claude Code gives it, and later lines fit that width', async ($, on) => {
  const { line, state } = engineBottom(on)
  state.answers[LONG] = failed(1)
  await start($)
  expect(await toggle($, 'on', typedAt(80))).toBe(ON_LINE)
  await begin($, 'turn-1')
  await times(3, () => bash($, LONG))
  expect(line()).toBe('npx jest --runInBand src/features/bi… failed 3× this turn')
  // Typed again in a wider terminal, then a narrower one: each next line fits that width.
  expect(await toggle($, 'on', typedAt(100))).toBe(ON_LINE)
  await times(3, () => bash($, LONG))
  expect(line()).toBe('npx jest --runInBand src/features/billing/src/features/b… failed 3× this turn')
  expect(await toggle($, 'on', typedAt(50))).toBe(ON_LINE)
  await times(3, () => bash($, LONG))
  expect(line()).toBe('npx je… failed 3× this turn')
})

test('a usage reply takes the width too; a width of 0 or less, or none, leaves the last one known', async ($, on) => {
  const { line, state } = engineBottom(on)
  state.answers[LONG] = failed(1)
  await start($)
  expect(await toggle($, '', typedAt(80))).toBe(USAGE)
  for (const columns of [0, -20]) expect(await toggle($, 'on', typedAt(columns))).toBe(ON_LINE)
  expect(await toggle($, 'on')).toBe(ON_LINE)
  await begin($, 'turn-1')
  await times(3, () => bash($, LONG))
  expect(line()).toBe('npx jest --runInBand src/features/bi… failed 3× this turn')
})

test('a width of 0 or less is not taken: the line still fits 60 columns', async ($, on) => {
  const { line, state } = engineBottom(on)
  state.answers[LONG] = failed(1)
  await start($)
  for (const columns of [0, -1]) expect(await toggle($, 'on', typedAt(columns))).toBe(ON_LINE)
  await begin($, 'turn-1')
  await times(3, () => bash($, LONG))
  expect(line()).toBe('npx jest --runIn… failed 3× this turn')
})

test('after /wait-loop in an 80-column terminal, a command of emoji or CJK still fits it', async ($, on) => {
  const { line, state } = engineBottom(on)
  const emoji = `echo ${'⚡✅❌⭐⌚☔'.repeat(10)}`
  const cjk = `echo ${'测试'.repeat(20)}`
  state.answers[emoji] = failed(1)
  state.answers[cjk] = failed(1)
  await start($)
  expect(await toggle($, 'on', typedAt(80))).toBe(ON_LINE)
  await begin($, 'turn-1')
  await times(3, () => bash($, emoji))
  expect(line()).toBe('echo ⚡✅❌⭐⌚☔⚡✅❌⭐⌚☔⚡✅❌… failed 3× this turn')
  await times(3, () => bash($, cjk))
  expect(line()).toBe('echo 测试测试测试测试测试测试测试测… failed 3× this turn')
})

test('control characters in a command never reach the status line', async ($, on) => {
  const { line, state, said } = engineBottom(on)
  const noisy = 'make\x1b[2J\x07\x9b build\r\n'
  state.answers[noisy] = failed(2)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, noisy))
  expect(line()).toBe('make[2J build failed 3× this turn')
  for (const text of said) expect(CONTROL.test(text ?? '')).toBe(false)
})
