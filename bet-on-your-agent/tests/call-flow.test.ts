/**
 * bet-green through the engine: `/call` placed between turns or before
 * Claude's first command, refused once one has started, scored against the
 * last command that ran in one log line when the turn stops, and kept on the
 * turn's bet record. The commands, the clock, git and the store are answered
 * by the test, each command in the shape Claude Code 2.1.319 and 2.1.346 gave
 * live. Nothing is run, fetched or sent to a model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { CALL_CLOSED_LINE, CALL_USAGE, NO_BASH_LINE } from '../hooks/call'
import { INTERRUPTED_LINE } from '../hooks/clock'
import { LOG_LEAD, lineBudget } from '../hooks/files'
import { readBetRecord } from '../hooks/record'

const ROOT = '/repo'
const SECOND = 1000
const MINUTE = 60 * SECOND

/**
 * Terminal columns as the test counts them, apart from the module's own count:
 * `●`, `✓`, `✗` and `…` as Claude Code draws them (two wide), everything else here one.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('●✓✗…'.includes(char) ? 2 : 1), 0)

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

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

/**
 * How each command comes back, by its text, in the shapes live captures on
 * Claude Code 2.1.319 and 2.1.346 gave. A command not listed exits 0.
 */
const ANSWERS: Record<string, unknown> = {
  true: passed(),
  'echo done': passed('done'),
  false: failed(1),
  "bash -c 'exit 3'": failed(3),
  nosuchcmd_xyz: failed(127, '/bin/bash: line 1: nosuchcmd_xyz: command not found'),
  // Exit 1, which Claude Code does not mark as an error.
  'grep zzznomatch README.md': {
    result: { stdout: '', stderr: '', interrupted: false, returnCodeInterpretation: 'No matches found' },
    text: '(Bash completed with no output)',
  },
  'sleep 30': { result: { stdout: '', stderr: '', interrupted: true } },
  // Run in the background: still running when its call comes back.
  'sleep 2; exit 5': {
    result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bdyqblyy6' },
    text: 'Command running in background with ID: bdyqblyy6.',
  },
  // Denied by a plugin's hook beneath, with a reason and with an empty one.
  'echo DENYME': { deny: 'denied for test' },
  'echo BLANKDENY': { deny: '' },
  // The person pressed No, and a permission deny rule matched.
  'touch /tmp/bet-call-flow/no.txt': refused(USER_SAID_NO),
  'cat /etc/hostname': refused('Permission to use Bash with command cat /etc/hostname has been denied.'),
  // Blocked by a PreToolUse hook in the user's settings.
  'echo BLOCKME': refused('PreToolUse:Bash hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n'),
}

const engineBottom = (on: On, entries: Record<string, unknown> = {}) => {
  // Starts at 0. A turn that starts at 0 still has a start.
  const time = mock.clock(on)
  const data: Record<string, unknown> = { extrasFrom: '1900-01-01', ...entries }
  const state = { failReads: false, failWrites: false }
  const logged: string[] = []
  const registered: unknown[] = []
  const writes: string[] = []
  const holds = new Map<string, { gate: Promise<void>; reach: () => void }>()
  // No store file here: a repair must not go looking at the real store files.
  on('env.get', ($, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? '/tmp/bet-call-flow' : undefined }))
  on('fs.exists', () => ({ value: false }))
  on('session.root', () => ({ value: ROOT }))
  on('store.get', ($, e) => {
    if (state.failReads) throw new Error('EIO: store unreadable for a moment')

    return { value: data[e.key] }
  })
  on('store.set', ($, e) => {
    if (state.failWrites) throw new Error('EROFS: store will not take the write')
    writes.push(e.key)
    data[e.key] = e.value

    return { value: undefined }
  })
  on('ui.log', ($, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => {
    registered.push(e)

    return { value: { command: e.name } }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('process.run', ($, e) => (e.argv.join(' ').includes('--show-toplevel') ? ran(`${ROOT}\n`) : ran('')))
  on('tool.call', { tool: 'Edit' }, () => ({ result: {} as never }))
  on('tool.call', { tool: 'Bash' }, async ($, e) => {
    const held = holds.get(e.command)
    if (held !== undefined) {
      holds.delete(e.command)
      held.reach()
      await held.gate
    }

    return (ANSWERS[e.command] ?? passed()) as never
  })
  on('classic.StopFailure', () => ({}))

  /**
   * Holds the next run of `command` at the tool, as a long command keeps it,
   * until `release()`. `reached` resolves once the call is there, past every
   * plugin's own start of it.
   */
  const hold = (command: string) => {
    let release = () => {}
    let reach = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const reached = new Promise<void>(resolve => {
      reach = resolve
    })
    holds.set(command, { gate, reach })

    return { reached, release: () => release() }
  }

  /** The bet-green lines logged so far: the rest of the plugin's log is not under test here. */
  const callLines = () =>
    logged.filter(line => line.startsWith('call ') || line === NO_BASH_LINE || line === INTERRUPTED_LINE)

  return { time, data, logged, registered, state, writes, hold, callLines }
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

const begin = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.start({ text: 'fix the build', turnId, ...(agentId === undefined ? {} : { agentId }) } as never)

const finish = (
  $: Engine,
  turnId: string,
  durationMs = MINUTE,
  extra: { agentId?: string; isAborted?: boolean; reason?: 'answer' | 'aborted' | 'error' | 'refusal' } = {},
) =>
  $.turn.complete({
    turnId,
    answer: 'done',
    durationMs,
    isAborted: extra.isAborted ?? false,
    reason: extra.reason ?? (extra.isAborted === true ? 'aborted' : 'answer'),
    ...(extra.agentId === undefined ? {} : { agentId: extra.agentId }),
  } as never)

const call = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({ command: 'call', args, text: `/call ${args}` } as never)

  return typeof result === 'object' && result !== null && 'text' in result ? String(result.text) : String(result)
}

/** One Bash call, Claude's own unless an `agentId` says it is a subagent's. */
const bash = ($: Engine, command: string, extra: { agentId?: string; run_in_background?: boolean } = {}) =>
  $.tool.call({ tool: 'Bash', command, ...extra } as never)

const lastGreenBet = async (data: Record<string, unknown>) => {
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })

  return record.calls.at(-1)?.green
}

const lastTurn = (data: Record<string, unknown>) => (data.turns as Record<string, unknown>[]).at(-1)

const hasGreenBet = (turn: Record<string, unknown> | undefined) => turn !== undefined && 'greenBet' in turn

test('/call is registered to run while a turn is in flight, after /clock', async ($, on) => {
  const { registered } = engineBottom(on)
  await start($)
  expect(registered).toContainEqual({
    name: 'call',
    description: "Bet on whether Claude's last command passes",
    argumentHint: '<green|red>',
    immediate: true,
  })
  expect((registered as { name: string }[]).map(one => one.name)).toEqual(['bet', 'bet-recap', 'files', 'clock', 'call', 'ask'])
})

test('no bet: nothing is printed and the record has no green entry', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual([])
  expect(hasGreenBet(lastTurn(data))).toBe(false)
  expect(await lastGreenBet(data)).toBeUndefined()
  expect((data.turns as unknown[]).length).toBe(1)
})

test('said green and the last command passed: a hit, saved to the record', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  expect(await call($, 'green')).toBe('call set · green · revealed when Claude stops')
  expect(callLines()).toEqual([])
  await bash($, 'echo done')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
  expect(lastTurn(data)?.greenBet).toEqual({ said: 'green', last: 'green', hit: true })
  expect(await lastGreenBet(data)).toEqual({ said: 'green', last: 'green', hit: true })
})

test('said green and the last command failed: a miss, saved as a miss', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call miss · said green · last Bash red'])
  expect(await lastGreenBet(data)).toEqual({ said: 'green', last: 'red', hit: false })
})

test('said red and the last command failed: a hit', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await bash($, "bash -c 'exit 3'")
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
  expect(await lastGreenBet(data)).toEqual({ said: 'red', last: 'red', hit: true })
})

test('said red and the last command passed: a miss', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'red')
  await bash($, 'true')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call miss · said red · last Bash green'])
  expect(await lastGreenBet(data)).toEqual({ said: 'red', last: 'green', hit: false })
})

test('case and spaces around the word do not matter, and the bet is kept lowercase', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  expect(await call($, '  GREEN  ')).toBe('call set · green · revealed when Claude stops')
  expect(await call($, '\tRed\n')).toBe('call set · red · revealed when Claude stops')
  await bash($, 'true')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call miss · said red · last Bash green'])
  expect(await lastGreenBet(data)).toEqual({ said: 'red', last: 'green', hit: false })
})

test('anything but green or red gets the usage line and keeps the bet already placed', async ($, on) => {
  const { callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'red')
  for (const args of ['', '   ', 'greenish', 'green red', 'gree', 'yes', 'pass', '0']) {
    expect(await call($, args)).toBe(CALL_USAGE)
  }
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
})

test('an invalid /call between turns gets the usage line and leaves no bet waiting', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  expect(await call($, 'greenish')).toBe(CALL_USAGE)
  await begin($, 'turn-1')
  await bash($, 'true')
  await finish($, 'turn-1')
  expect(callLines()).toEqual([])
  expect(await lastGreenBet(data)).toBeUndefined()
})

test('a bet placed between turns counts for the next turn, once, then clears', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await begin($, 'turn-1')
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
  // Used once: the turn after has no bet.
  await begin($, 'turn-2')
  await bash($, 'false')
  await finish($, 'turn-2')
  expect(callLines()).toHaveLength(1)
  // Between turns again, after a turn that ran a command: bets are open for the next one.
  expect(await call($, 'green')).toBe('call set · green · revealed when Claude stops')
  await begin($, 'turn-3')
  await bash($, 'true')
  await finish($, 'turn-3')
  expect(callLines()).toEqual(['call hit · said red · last Bash red', 'call hit · said green · last Bash green'])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.greenBet)).toEqual([
    { said: 'red', last: 'red', hit: true },
    undefined,
    { said: 'green', last: 'green', hit: true },
  ])
})

test('a second bet between turns replaces the first', async ($, on) => {
  const { callLines } = engineBottom(on)
  await start($)
  await call($, 'green')
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await begin($, 'turn-1')
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
})

test("a between-turns bet can be replaced in the turn until Claude's first command", async ($, on) => {
  const { callLines } = engineBottom(on)
  await start($)
  await call($, 'green')
  await begin($, 'turn-1')
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await bash($, 'true')
  expect(await call($, 'green')).toBe(CALL_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call miss · said red · last Bash green'])
})

test('a new /call before the first command replaces the bet', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
  expect(await lastGreenBet(data)).toEqual({ said: 'red', last: 'red', hit: true })
})

test("bets close at Claude's first command: anything typed after gets the closed line and writes nothing", async ($, on) => {
  const { data, writes, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'echo done')
  const before = writes.length
  expect(await call($, 'red')).toBe(CALL_CLOSED_LINE)
  // Closed whatever is typed: an invalid /call gets the same line.
  for (const args of ['', 'greenish', 'green red', 'GREEN']) expect(await call($, args)).toBe(CALL_CLOSED_LINE)
  expect(writes.length).toBe(before)
  await finish($, 'turn-1')
  // The bet placed before the command is the one scored.
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
  expect(await lastGreenBet(data)).toEqual({ said: 'green', last: 'green', hit: true })
  // And none of the refused ones waits for the next turn.
  await begin($, 'turn-2')
  await bash($, 'false')
  await finish($, 'turn-2')
  expect(callLines()).toHaveLength(1)
})

test("a first bet after Claude's first command is refused and nothing is revealed", async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await bash($, 'true')
  expect(await call($, 'green')).toBe(CALL_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(callLines()).toEqual([])
  expect(hasGreenBet(lastTurn(data))).toBe(false)
})

test('bets close as the first command starts, not when it ends: a bet while it runs is refused', async ($, on) => {
  const { hold, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  const slow = hold('echo done')
  const running = bash($, 'echo done')
  await slow.reached
  expect(await call($, 'red')).toBe(CALL_CLOSED_LINE)
  slow.release()
  await running
  expect(await call($, 'red')).toBe(CALL_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
})

test('a first bet while the first command runs is refused too', async ($, on) => {
  const { data, hold, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  const slow = hold('false')
  const running = bash($, 'false')
  await slow.reached
  expect(await call($, 'red')).toBe(CALL_CLOSED_LINE)
  slow.release()
  await running
  await finish($, 'turn-1')
  expect(callLines()).toEqual([])
  expect(await lastGreenBet(data)).toBeUndefined()
})

test('a bet that read bets as open just before the first command started is refused as it is written', async ($, on) => {
  const { callLines } = engineBottom(on)
  // The next read of the open bet answers what stood when it was asked, and
  // only once released: a /call that read the bet a moment before Claude's
  // first command started.
  let isArmed = false
  let reach = () => {}
  let release = () => {}
  const reached = new Promise<void>(resolve => {
    reach = resolve
  })
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  on('state.get', async ($, e, next) => {
    const stood = await next(e)
    if (isArmed && e.plugin === 'bet-on-your-agent' && e.key === 'open') {
      isArmed = false
      reach()
      await gate
    }

    return stood
  })
  await start($)
  await begin($, 'turn-1')
  isArmed = true
  const placing = call($, 'green')
  await reached
  await bash($, 'true')
  release()
  expect(await placing).toBe(CALL_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(callLines()).toEqual([])
})

test('a command still out when its turn ended does not count toward the next turn', async ($, on) => {
  const { hold, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  const slow = hold('false')
  const late = bash($, 'false')
  await slow.reached
  await finish($, 'turn-1', MINUTE, { isAborted: true })
  await begin($, 'turn-2')
  expect(await call($, 'green')).toBe('call set · green · revealed when Claude stops')
  await bash($, 'true')
  // The first turn's command comes back last, failed.
  slow.release()
  await late
  await finish($, 'turn-2')
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
})

test('the last command decides: passed then failed is red, failed then passed is green', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'true')
  await bash($, 'false')
  await finish($, 'turn-1')
  await begin($, 'turn-2')
  await call($, 'green')
  await bash($, 'false')
  await bash($, 'true')
  await finish($, 'turn-2')
  expect(callLines()).toEqual(['call miss · said green · last Bash red', 'call hit · said green · last Bash green'])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.greenBet)).toEqual([
    { said: 'green', last: 'red', hit: false },
    { said: 'green', last: 'green', hit: true },
  ])
})

test('the last command to finish decides, not the last to start', async ($, on) => {
  const { hold, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'red')
  // Started first, finished last: it passed.
  const slow = hold('echo done')
  const first = bash($, 'echo done')
  await slow.reached
  await bash($, 'false')
  slow.release()
  await first
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call miss · said red · last Bash green'])
})

test("a subagent's commands neither close bets nor count", async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await begin($, 'sub-1', 'agent-1')
  await bash($, 'echo done', { agentId: 'agent-1' })
  await bash($, 'false', { agentId: 'agent-1' })
  // Still open: a bet after the subagent's commands is taken.
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  expect(callLines()).toEqual([])
  await finish($, 'turn-1')
  // Claude itself ran nothing.
  expect(callLines()).toEqual([NO_BASH_LINE])
  expect(hasGreenBet(lastTurn(data))).toBe(false)
  expect(await lastGreenBet(data)).toBeUndefined()
})

test("a subagent's failed command after Claude's own does not change the last command", async ($, on) => {
  const { callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'true')
  await bash($, 'false', { agentId: 'agent-1' })
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
})

test('a denied command neither closes bets nor counts, an empty reason included', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'echo DENYME')
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await bash($, 'echo BLANKDENY')
  expect(await call($, 'green')).toBe('call set · green · revealed when Claude stops')
  await finish($, 'turn-1')
  // Only denied commands: none ran.
  expect(callLines()).toEqual([NO_BASH_LINE])
  expect(hasGreenBet(lastTurn(data))).toBe(false)
  // A denied one after a command that ran leaves that one the last.
  await begin($, 'turn-2')
  await call($, 'red')
  await bash($, 'false')
  await bash($, 'echo DENYME')
  await bash($, 'echo BLANKDENY')
  await finish($, 'turn-2')
  expect(callLines()).toEqual([NO_BASH_LINE, 'call hit · said red · last Bash red'])
})

test('a command the person said no to, a deny rule refused, or a settings hook blocked, neither closes bets nor counts', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'red')
  await bash($, 'touch /tmp/bet-call-flow/no.txt')
  expect(await call($, 'green')).toBe('call set · green · revealed when Claude stops')
  await bash($, 'cat /etc/hostname')
  expect(await call($, 'green')).toBe('call set · green · revealed when Claude stops')
  await bash($, 'echo BLOCKME')
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await finish($, 'turn-1')
  expect(callLines()).toEqual([NO_BASH_LINE])
  expect(hasGreenBet(lastTurn(data))).toBe(false)
  // Refused after a command that passed: that one is still the last, not a red.
  await begin($, 'turn-2')
  await call($, 'green')
  await bash($, 'true')
  await bash($, 'touch /tmp/bet-call-flow/no.txt')
  await bash($, 'cat /etc/hostname')
  await bash($, 'echo BLOCKME')
  await finish($, 'turn-2')
  expect(callLines()).toEqual([NO_BASH_LINE, 'call hit · said green · last Bash green'])
})

test('a non-zero exit is red: exit 1, exit 3, a command not found, and an interrupted command', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  for (const [at, command] of ['false', "bash -c 'exit 3'", 'nosuchcmd_xyz', 'sleep 30'].entries()) {
    await begin($, `turn-${at}`)
    await call($, 'green')
    await bash($, command)
    await finish($, `turn-${at}`)
  }
  expect(callLines()).toEqual(Array.from({ length: 4 }, () => 'call miss · said green · last Bash red'))
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.greenBet)).toEqual(Array.from({ length: 4 }, () => ({ said: 'green', last: 'red', hit: false })))
})

test('grep with no match is red, though Claude Code does not mark it as an error', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'grep zzznomatch README.md')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call miss · said green · last Bash red'])
  expect(await lastGreenBet(data)).toEqual({ said: 'green', last: 'red', hit: false })
})

test('a turn with no command says so, scores nothing and keeps no green entry', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' })
  await finish($, 'turn-1')
  expect(callLines()).toEqual([NO_BASH_LINE])
  expect(hasGreenBet(lastTurn(data))).toBe(false)
  expect(await lastGreenBet(data)).toBeUndefined()
  // Used up: the next turn has no bet.
  await begin($, 'turn-2')
  await bash($, 'true')
  await finish($, 'turn-2')
  expect(callLines()).toEqual([NO_BASH_LINE])
})

test('a command moved to the background closes bets but does not decide', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  // It passed, then one went to the background: the one that passed is the last known.
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'echo done')
  await bash($, 'sleep 2; exit 5', { run_in_background: true })
  await finish($, 'turn-1')
  // Only one in the background: it ran, so bets closed, but no exit is known.
  await begin($, 'turn-2')
  await call($, 'red')
  await bash($, 'sleep 2; exit 5', { run_in_background: true })
  expect(await call($, 'green')).toBe(CALL_CLOSED_LINE)
  await finish($, 'turn-2')
  expect(callLines()).toEqual(['call hit · said green · last Bash green', NO_BASH_LINE])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.greenBet)).toEqual([{ said: 'green', last: 'green', hit: true }, undefined])
})

test('an interrupted turn says it scores nothing, keeps no green entry, and the next turn starts fresh', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'true')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(callLines()).toEqual([INTERRUPTED_LINE])
  const turn = lastTurn(data)
  expect(turn?.isAborted).toBe(true)
  expect(hasGreenBet(turn)).toBe(false)
  expect(await lastGreenBet(data)).toBeUndefined()
  await begin($, 'turn-2')
  await bash($, 'true')
  await finish($, 'turn-2')
  expect(callLines()).toEqual([INTERRUPTED_LINE])
})

test('a turn that ends on an API error voids the bet, at 0s and after a long run alike', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await call($, 'green')
  await begin($, 'turn-1')
  await bash($, 'true')
  await finish($, 'turn-1', 0, { reason: 'error', isAborted: false })
  await call($, 'red')
  await begin($, 'turn-2')
  await bash($, 'false')
  await finish($, 'turn-2', 10 * MINUTE, { reason: 'error', isAborted: false })
  expect(callLines()).toEqual([INTERRUPTED_LINE, INTERRUPTED_LINE])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.isAborted)).toEqual([false, false])
  expect(turns.some(one => 'greenBet' in one)).toBe(false)
  expect(await lastGreenBet(data)).toBeUndefined()
  // Neither bet carries over.
  await begin($, 'turn-3')
  await bash($, 'true')
  await finish($, 'turn-3')
  expect(callLines()).toHaveLength(2)
})

test('a refusal still scores the bet', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'red')
  await bash($, 'false')
  await finish($, 'turn-1', 3 * SECOND, { reason: 'refusal', isAborted: false })
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
  expect(await lastGreenBet(data)).toEqual({ said: 'red', last: 'red', hit: true })
})

test('a 0s answered turn still scores: duration is not the error signal', async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await call($, 'green')
  await begin($, 'turn-1')
  await bash($, 'true')
  await finish($, 'turn-1', 0, { reason: 'answer', isAborted: false })
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
  expect(await lastGreenBet(data)).toEqual({ said: 'green', last: 'green', hit: true })
})

test('with /clock and /call both on an interrupted turn, the interrupted line is printed once', async ($, on) => {
  const { data, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await $.command.run({ command: 'clock', args: '2m', text: '/clock 2m' } as never)
  await call($, 'green')
  await bash($, 'true')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(logged.filter(line => line === INTERRUPTED_LINE)).toHaveLength(1)
  // The same on an API-error turn.
  await begin($, 'turn-2')
  await $.command.run({ command: 'clock', args: '2m', text: '/clock 2m' } as never)
  await call($, 'red')
  await bash($, 'false')
  await finish($, 'turn-2', 0, { reason: 'error', isAborted: false })
  expect(logged.filter(line => line === INTERRUPTED_LINE)).toHaveLength(2)
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.some(one => 'greenBet' in one || 'clockBet' in one)).toBe(false)
})

test('/files, /clock and /call in one turn: each reveals its own line and all three are saved', async ($, on) => {
  const { data, logged, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await $.command.run({ command: 'files', args: 'src/a.ts', text: '/files src/a.ts' } as never)
  await $.command.run({ command: 'clock', args: '2m', text: '/clock 2m' } as never)
  await call($, 'green')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' })
  await bash($, 'echo done')
  await finish($, 'turn-1', 101 * SECOND)
  expect(logged).toContain('files hit 1/1 · src/a.ts ✓')
  expect(logged).toContain('clock hit · said 2m · took 1m 41s')
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })
  expect(record.calls.at(-1)?.files).toEqual({ said: ['src/a.ts'], hit: ['src/a.ts'] })
  expect(record.calls.at(-1)?.clock).toEqual({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true })
  expect(record.calls.at(-1)?.green).toEqual({ said: 'green', last: 'green', hit: true })
})

test("a subagent's turn neither takes up a bet placed between turns nor ends one", async ($, on) => {
  const { callLines } = engineBottom(on)
  await start($)
  await call($, 'green')
  await begin($, 'sub-1', 'agent-1')
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  expect(callLines()).toEqual([])
  await begin($, 'turn-1')
  // The subagent's turn ended, and the main turn's bet is still open and still its own.
  await begin($, 'sub-2', 'agent-2')
  await finish($, 'sub-2', 10 * SECOND, { agentId: 'agent-2' })
  expect(callLines()).toEqual([])
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
  await bash($, 'false')
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said red · last Bash red'])
})

test("a turn end that is not the bet's turn reveals nothing and keeps nothing", async ($, on) => {
  const { data, callLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'true')
  await finish($, 'turn-other')
  expect(callLines()).toEqual([])
  expect(await lastGreenBet(data)).toBeUndefined()
})

test('every stop line fits 80 columns with its lead', async ($, on) => {
  const { callLines } = engineBottom(on)
  await start($)
  const turns: [string, string, { isAborted?: boolean }][] = [
    ['green', 'true', {}],
    ['green', 'false', {}],
    ['red', 'false', {}],
    ['red', 'true', {}],
    ['red', 'echo DENYME', {}],
    ['green', 'true', { isAborted: true }],
  ]
  for (const [at, [said, command, extra]] of turns.entries()) {
    await begin($, `turn-${at}`)
    await call($, said)
    await bash($, command)
    await finish($, `turn-${at}`, MINUTE, extra)
  }
  expect(callLines()).toEqual([
    'call hit · said green · last Bash green',
    'call miss · said green · last Bash red',
    'call hit · said red · last Bash red',
    'call miss · said red · last Bash green',
    NO_BASH_LINE,
    INTERRUPTED_LINE,
  ])
  for (const line of callLines()) expect(cols(LOG_LEAD + line) <= lineBudget(80)).toBe(true)
})

test('a store that will not take the write still reveals the bet and ends the turn', async ($, on) => {
  const { state, callLines, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await bash($, 'true')
  state.failWrites = true
  await finish($, 'turn-1')
  expect(callLines()).toEqual(['call hit · said green · last Bash green'])
  expect(logged).toContain("couldn't save that turn")
  // The turn is over: a /call now waits for the next turn instead of meeting closed bets.
  expect(await call($, 'red')).toBe('call set · red · revealed when Claude stops')
})

test("the command's result comes back as the tool gave it, bet or no bet", async ($, on) => {
  engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  for (const [command, answer] of Object.entries(ANSWERS)) expect(await bash($, command)).toEqual(answer as never)
  await begin($, 'sub-1', 'agent-1')
  expect(await bash($, 'false', { agentId: 'agent-1' })).toEqual(ANSWERS.false as never)
})

test('a /call bet leaves the confidence bet, the file count, the duration bonus and the challenge as they were', async ($, on) => {
  const { data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await call($, 'green')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' })
  await bash($, 'echo done')
  await bash($, 'echo DENYME')
  await finish($, 'turn-1', 101 * SECOND)
  const turn = lastTurn(data)
  expect(turn?.durationMs).toBe(101 * SECOND)
  expect(turn?.files).toBe(1)
  expect(turn?.filesBucket).toBe('1')
  // Every call Claude made counts toward the tool-call bonus, the denied one included.
  expect(turn?.toolCalls).toBe(3)
  expect(turn?.saidConfidence).toBeUndefined()
  // The first turn's bonus question is the duration one, scored off the same duration.
  expect(turn?.bonusDim).toBe('duration')
  expect(turn?.bonusActual).toBe('>90s')
  expect(turn?.saidBonus).toBeUndefined()
  const challenges = data.dailyChallenges as Record<string, unknown>[]
  expect(challenges).toHaveLength(1)
  expect(challenges[0]?.isNotTaken).toBe(true)
})
