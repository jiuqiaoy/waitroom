/**
 * wait-loop through the engine: Claude's own Bash calls counted per command,
 * the status line set at the third failure in a row, kept after Claude stops
 * and cleared when the next turn starts, and `/wait-loop on|off`. Each
 * command comes back in the shape Claude Code 2.1.319 and 2.1.346 gave live.
 * Nothing is run, fetched or sent to a model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, test } from 'claude-code/testing'

import { OFF_LINE, ON_LINE, USAGE } from '../hooks/loop'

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

const engineBottom = (on: On, entries: Record<string, unknown> = {}) => {
  const data: Record<string, unknown> = { ...entries }
  const state = { answers: { ...ANSWERS } as Record<string, unknown>, failStore: false }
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

const toggle = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({ command: 'wait-loop', args, text: `/wait-loop ${args}` } as never)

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
  expect(line()).toBe('grep zzznomatch README.md failed 3× this turn')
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
  expect(OFF_LINE).toBe('wait-loop off · /wait-loop on to turn it back on')
  expect(line()).toBeUndefined()
  expect(data.disabled).toBe(true)
  await times(5, () => bash($, 'npm test'))
  expect(line()).toBeUndefined()
  expect(await toggle($, 'on')).toBe(ON_LINE)
  expect(ON_LINE).toBe('wait-loop on · reports repeated failing commands')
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

test('anything but on or off gets the usage line and changes nothing', async ($, on) => {
  const { line, data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, 'npm test'))
  for (const args of ['', 'toggle', 'on off']) expect(await toggle($, args)).toBe(USAGE)
  expect(line()).toBe('npm test failed 3× this turn')
  expect('disabled' in data).toBe(false)
})

test('a long command is cut with … so the line fits 80 columns', async ($, on) => {
  const { line, state } = engineBottom(on)
  const long = `npx jest --runInBand ${'src/features/billing/'.repeat(4)}invoice.test.ts`
  state.answers[long] = failed(1)
  await start($)
  await begin($, 'turn-1')
  await times(3, () => bash($, long))
  expect(line()).toBe('npx jest --runInBand src/features/bil… failed 3× this turn')
})
