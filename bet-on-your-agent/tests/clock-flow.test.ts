/**
 * bet-clock through the engine: `/clock` placed between turns or in a turn's
 * first 20s, refused after them, scored against the turn's duration in one
 * log line when the turn stops, and kept on the turn's bet record. The clock,
 * git and the store are answered by the test. Nothing is fetched or sent to
 * a model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { CLOCK_CLOSED_LINE, CLOCK_USAGE, INTERRUPTED_LINE } from '../hooks/clock'
import { LOG_LEAD, lineBudget, NO_EDITS_LINE } from '../hooks/files'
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

const engineBottom = (on: On, entries: Record<string, unknown> = {}, opts: { hookLog?: string } = {}) => {
  // Starts at 0. A turn that starts at 0 still has a start.
  const time = mock.clock(on)
  const data: Record<string, unknown> = { extrasFrom: '1900-01-01', ...entries }
  const state = { failReads: false, failWrites: false }
  const logged: string[] = []
  const registered: unknown[] = []
  const writes: string[] = []
  const fsWrites: string[] = []
  const hookLog: { text: string } = { text: '' }
  // No store file here: a repair must not go looking at the real store files.
  on('env.get', ($, e) => {
    if (e.name === 'CLAUDE_CONFIG_DIR') return { value: '/tmp/bet-clock-flow' }
    if (e.name === 'BET_ON_YOUR_AGENT_HOOK_LOG') return { value: opts.hookLog }

    return { value: undefined }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.read', ($, e) => {
    if (opts.hookLog !== undefined && e.path === opts.hookLog) return { value: hookLog.text }
    throw new Error('ENOENT')
  })
  on('fs.write', ($, e) => {
    fsWrites.push(e.path)
    hookLog.text = e.text

    return { value: undefined }
  })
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
  on('classic.StopFailure', () => ({}))

  /** The bet-clock lines logged so far: the rest of the plugin's log is not under test here. */
  const clockLines = () => logged.filter(line => line.startsWith('clock ') || line === INTERRUPTED_LINE)

  return { time, data, logged, registered, state, writes, fsWrites, clockLines, hookLog }
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

const begin = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.start({ text: 'fix the build', turnId, ...(agentId === undefined ? {} : { agentId }) } as never)

const finish = (
  $: Engine,
  turnId: string,
  durationMs: number,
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

const clock = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({ command: 'clock', args, text: `/clock ${args}` } as never)

  return typeof result === 'object' && result !== null && 'text' in result ? String(result.text) : String(result)
}

const lastClockBet = async (data: Record<string, unknown>) => {
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })

  return record.calls.at(-1)?.clock
}

const lastTurn = (data: Record<string, unknown>) => (data.turns as Record<string, unknown>[]).at(-1)

test('/clock is registered to run while a turn is in flight, beside /files', async ($, on) => {
  const { registered } = engineBottom(on)
  await start($)
  expect(registered).toContainEqual({
    name: 'clock',
    description: 'Bet on how long Claude takes this turn',
    argumentHint: '<time>',
    immediate: true,
  })
  expect((registered as { name: string }[]).map(one => one.name)).toEqual(['bet', 'bet-recap', 'files', 'clock', 'call', 'ask'])
})

test('no bet: nothing is printed and the record has no clock entry', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await finish($, 'turn-1', 2 * MINUTE)
  expect(clockLines()).toEqual([])
  expect(await lastClockBet(data)).toBeUndefined()
  expect(lastTurn(data)?.clockBet).toBeUndefined()
  expect((data.turns as unknown[]).length).toBe(1)
})

test('a bet in the first 20s is scored when Claude stops, and saved to the record', async ($, on) => {
  const { time, data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await time.advance(5 * SECOND)
  expect(await clock($, '2m')).toBe('clock set · 2m · revealed when Claude stops')
  expect(clockLines()).toEqual([])
  await finish($, 'turn-1', 101 * SECOND)
  expect(clockLines()).toEqual(['clock hit · said 2m · took 1m 41s'])
  expect(lastTurn(data)?.clockBet).toEqual({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true })
  expect(await lastClockBet(data)).toEqual({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true })
})

test('a miss says so, and is saved as a miss', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  await finish($, 'turn-1', 252 * SECOND)
  expect(clockLines()).toEqual(['clock miss · said 2m · took 4m 12s'])
  expect(await lastClockBet(data)).toEqual({ saidMs: 2 * MINUTE, tookMs: 252 * SECOND, hit: false })
})

test('bets close 20s into the turn: a bet at 19.999s counts, one at 20s is refused', async ($, on) => {
  const { time, data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await time.advance(19_999)
  expect(await clock($, '45s')).toBe('clock set · 45s · revealed when Claude stops')
  await time.advance(1)
  expect(await clock($, '2m')).toBe(CLOCK_CLOSED_LINE)
  // Closed whatever is typed: an invalid /clock gets the same line.
  expect(await clock($, '')).toBe(CLOCK_CLOSED_LINE)
  expect(await clock($, '1m 30s')).toBe(CLOCK_CLOSED_LINE)
  await finish($, 'turn-1', 50 * SECOND)
  expect(clockLines()).toEqual(['clock hit · said 45s · took 50s'])
  expect(await lastClockBet(data)).toEqual({ saidMs: 45 * SECOND, tookMs: 50 * SECOND, hit: true })
})

test('a first bet after 20s is refused and nothing is revealed', async ($, on) => {
  const { time, data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await time.advance(20 * SECOND)
  expect(await clock($, '2m')).toBe(CLOCK_CLOSED_LINE)
  await time.advance(10 * MINUTE)
  expect(await clock($, '45s')).toBe(CLOCK_CLOSED_LINE)
  await finish($, 'turn-1', 2 * MINUTE)
  expect(clockLines()).toEqual([])
  expect(await lastClockBet(data)).toBeUndefined()
})

test('a new /clock inside the window replaces the bet', async ($, on) => {
  const { time, data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await time.advance(1 * SECOND)
  await clock($, '2m')
  await time.advance(10 * SECOND)
  expect(await clock($, '45s')).toBe('clock set · 45s · revealed when Claude stops')
  await finish($, 'turn-1', 40 * SECOND)
  expect(clockLines()).toEqual(['clock hit · said 45s · took 40s'])
  expect(await lastClockBet(data)).toEqual({ saidMs: 45 * SECOND, tookMs: 40 * SECOND, hit: true })
})

test('an invalid /clock gets the usage line and keeps the bet already placed', async ($, on) => {
  const { clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  for (const args of ['', '1m 30s', '45', '0s', '4s', '61m', '3601s', '1.5m', '2m extra', '2m60s', '1m90s', '2m0s', '0m5s']) {
    expect(await clock($, args)).toBe(CLOCK_USAGE)
  }
  await finish($, 'turn-1', 2 * MINUTE)
  expect(clockLines()).toEqual(['clock hit · said 2m · took 2m'])
})

test('a bet placed between turns counts for the next turn, once, then clears', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  expect(await clock($, '2m')).toBe('clock set · 2m · revealed when Claude stops')
  // A second one between turns replaces the first.
  expect(await clock($, '1m30s')).toBe('clock set · 1m 30s · revealed when Claude stops')
  await begin($, 'turn-1')
  await finish($, 'turn-1', 100 * SECOND)
  expect(clockLines()).toEqual(['clock hit · said 1m 30s · took 1m 40s'])
  // Used once: the turn after has no bet.
  await begin($, 'turn-2')
  await finish($, 'turn-2', 100 * SECOND)
  expect(clockLines()).toHaveLength(1)
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.clockBet)).toEqual([{ saidMs: 90 * SECOND, tookMs: 100 * SECOND, hit: true }, undefined])
})

test('a between-turns bet can be replaced in the first 20s of the turn', async ($, on) => {
  const { time, clockLines } = engineBottom(on)
  await start($)
  await clock($, '2m')
  await time.advance(5 * MINUTE)
  await begin($, 'turn-1')
  await time.advance(10 * SECOND)
  expect(await clock($, '1m')).toBe('clock set · 1m · revealed when Claude stops')
  await finish($, 'turn-1', MINUTE)
  expect(clockLines()).toEqual(['clock hit · said 1m · took 1m'])
})

test('a between-turns bet stands once the turn is 20s in', async ($, on) => {
  const { time, clockLines } = engineBottom(on)
  await start($)
  await clock($, '2m')
  await begin($, 'turn-1')
  await time.advance(25 * SECOND)
  expect(await clock($, '1m')).toBe(CLOCK_CLOSED_LINE)
  await finish($, 'turn-1', 2 * MINUTE)
  expect(clockLines()).toEqual(['clock hit · said 2m · took 2m'])
})

test('an invalid /clock between turns gets the usage line and leaves no bet waiting', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  expect(await clock($, '1m 30s')).toBe(CLOCK_USAGE)
  await begin($, 'turn-1')
  await finish($, 'turn-1', 90 * SECOND)
  expect(clockLines()).toEqual([])
  expect(await lastClockBet(data)).toBeUndefined()
})

test("the window is each turn's own: the next turn takes bets from its own start", async ($, on) => {
  const { time, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await time.advance(30 * SECOND)
  expect(await clock($, '1m')).toBe(CLOCK_CLOSED_LINE)
  await finish($, 'turn-1', 30 * SECOND)
  await time.advance(MINUTE)
  await begin($, 'turn-2')
  await time.advance(19 * SECOND)
  expect(await clock($, '1m')).toBe('clock set · 1m · revealed when Claude stops')
  await time.advance(1 * SECOND)
  expect(await clock($, '2m')).toBe(CLOCK_CLOSED_LINE)
  await finish($, 'turn-2', 61 * SECOND)
  expect(clockLines()).toEqual(['clock hit · said 1m · took 1m 1s'])
})

test('a hit at 25% of the actual time, edge included, and a miss one second past it', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  // Took 1m 36s: a quarter is 24s, and 2m is 24s off.
  await begin($, 'turn-1')
  await clock($, '2m')
  await finish($, 'turn-1', 96 * SECOND)
  // Took 1m 35s: a quarter is 23.75s, and 2m is 25s off.
  await begin($, 'turn-2')
  await clock($, '2m')
  await finish($, 'turn-2', 95 * SECOND)
  // Took 2m 40s: a quarter is 40s, and 2m is 40s off. A quarter of the guess would be 30s.
  await begin($, 'turn-3')
  await clock($, '2m')
  await finish($, 'turn-3', 160 * SECOND)
  // Took 2m 41s: a quarter is 40.25s, and 2m is 41s off.
  await begin($, 'turn-4')
  await clock($, '2m')
  await finish($, 'turn-4', 161 * SECOND)
  expect(clockLines()).toEqual([
    'clock hit · said 2m · took 1m 36s',
    'clock miss · said 2m · took 1m 35s',
    'clock hit · said 2m · took 2m 40s',
    'clock miss · said 2m · took 2m 41s',
  ])
  const turns = data.turns as { clockBet?: { hit: boolean } }[]
  expect(turns.map(one => one.clockBet?.hit)).toEqual([true, false, true, false])
})

test('a hit at the 10s floor, edge included, and a miss one second past it', async ($, on) => {
  const { clockLines } = engineBottom(on)
  await start($)
  // Took 20s: a quarter is 5s, but the band is never under 10s, and 30s is 10s off.
  await begin($, 'turn-1')
  await clock($, '30s')
  await finish($, 'turn-1', 20 * SECOND)
  // Took 19s: 30s is 11s off.
  await begin($, 'turn-2')
  await clock($, '30s')
  await finish($, 'turn-2', 19 * SECOND)
  // Took 20s, and 26s is 6s off: inside the floor, outside a quarter.
  await begin($, 'turn-3')
  await clock($, '26s')
  await finish($, 'turn-3', 20 * SECOND)
  // Took 15s: 5s is 10s off.
  await begin($, 'turn-4')
  await clock($, '5s')
  await finish($, 'turn-4', 15 * SECOND)
  // Took 16s: 5s is 11s off.
  await begin($, 'turn-5')
  await clock($, '5s')
  await finish($, 'turn-5', 16 * SECOND)
  expect(clockLines()).toEqual([
    'clock hit · said 30s · took 20s',
    'clock miss · said 30s · took 19s',
    'clock hit · said 26s · took 20s',
    'clock hit · said 5s · took 15s',
    'clock miss · said 5s · took 16s',
  ])
})

test('the bet is scored on the seconds the stop line shows, and the record keeps the milliseconds', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  // Took 34.999s reads 35s, and 45s is 10s off: on the floor. By the milliseconds, 10.001s.
  await begin($, 'turn-1')
  await clock($, '45s')
  await finish($, 'turn-1', 34_999)
  // Took 19.5s reads 20s, and 30s is 10s off. Took 19.499s reads 19s: 11s off.
  await begin($, 'turn-2')
  await clock($, '30s')
  await finish($, 'turn-2', 19_500)
  await begin($, 'turn-3')
  await clock($, '30s')
  await finish($, 'turn-3', 19_499)
  expect(clockLines()).toEqual([
    'clock hit · said 45s · took 35s',
    'clock hit · said 30s · took 20s',
    'clock miss · said 30s · took 19s',
  ])
  const turns = data.turns as { clockBet?: unknown }[]
  expect(turns.map(one => one.clockBet)).toEqual([
    { saidMs: 45 * SECOND, tookMs: 34_999, hit: true },
    { saidMs: 30 * SECOND, tookMs: 19_500, hit: true },
    { saidMs: 30 * SECOND, tookMs: 19_499, hit: false },
  ])
})

test('an interrupted turn says it scores nothing and keeps no clock entry', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
  const turn = lastTurn(data)
  expect(turn?.isAborted).toBe(true)
  expect(turn !== undefined && 'clockBet' in turn).toBe(false)
  expect(await lastClockBet(data)).toBeUndefined()
})

test('an interrupted turn with no clock bet prints nothing', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(clockLines()).toEqual([])
  expect(lastTurn(data)?.isAborted).toBe(true)
})

test('the bet after an interrupted turn starts fresh', async ($, on) => {
  const { clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  await begin($, 'turn-2')
  await finish($, 'turn-2', 2 * MINUTE)
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
})

test('a turn that ends on an API error or quota limit voids the clock bet, as an interrupt does', async ($, on) => {
  // Fixture: tests/fixtures/quota-turn-2.1.337.json — sanitized assistant
  // entry from the real 2.1.337 UX transcript (isApiErrorMessage, error
  // rate_limit, apiError usage_limit_reached). Hook stdin was not recorded.
  // The finish payload is inferred from 2.1.319 and 2.1.337 typings:
  // reason 'error', isAborted false, durationMs 0 (the screen showed took 0s).
  const { data, clockLines } = engineBottom(on)
  await start($)
  await clock($, '59m59s')
  await begin($, 'turn-1')
  await finish($, 'turn-1', 0, { reason: 'error', isAborted: false })
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
  const turn = lastTurn(data)
  expect(turn?.isAborted).toBe(false)
  expect(turn !== undefined && 'clockBet' in turn).toBe(false)
  expect(await lastClockBet(data)).toBeUndefined()
})

test('the bet after an API-error turn starts fresh', async ($, on) => {
  const { clockLines } = engineBottom(on)
  await start($)
  await clock($, '59m59s')
  await begin($, 'turn-1')
  await finish($, 'turn-1', 0, { reason: 'error', isAborted: false })
  await begin($, 'turn-2')
  await finish($, 'turn-2', MINUTE)
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
})

test('a 0s answered turn still scores: duration is not the error signal', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await clock($, '59m59s')
  await begin($, 'turn-1')
  await finish($, 'turn-1', 0, { reason: 'answer', isAborted: false })
  expect(clockLines()).toEqual(['clock miss · said 59m 59s · took 0s'])
  expect(await lastClockBet(data)).toEqual({ saidMs: 59 * MINUTE + 59 * SECOND, tookMs: 0, hit: false })
  // Bonus and daily still score on a 0s answered turn, as they did before.
  const turn = lastTurn(data)
  expect(turn?.bonusDim).toBe('duration')
  expect(turn?.bonusActual).toBe('<30s')
  const challenges = data.dailyChallenges as Record<string, unknown>[]
  expect(challenges).toHaveLength(1)
  expect(challenges[0]?.isNotTaken).toBe(true)
})

test('an API-error or quota turn does not score the bonus question or the daily challenge', async ($, on) => {
  const { data, clockLines, logged } = engineBottom(on)
  await start($)
  await clock($, '59m59s')
  await begin($, 'turn-1')
  await $.command.run({ command: 'files', args: 'src/a.ts', text: '/files src/a.ts' } as never)
  await finish($, 'turn-1', 0, { reason: 'error', isAborted: false })
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
  expect(logged).toContain(NO_EDITS_LINE)
  const turn = lastTurn(data)
  expect(turn?.isAborted).toBe(false)
  expect(turn !== undefined && 'clockBet' in turn).toBe(false)
  expect(turn?.filesBet).toEqual({ said: ['src/a.ts'], hit: [], isUnscored: true })
  expect(turn?.saidConfidence).toBeUndefined()
  expect(turn?.bonusDim).toBe('duration')
  expect(turn !== undefined && 'bonusActual' in turn).toBe(false)
  expect(data.dailyChallenges).toBeUndefined()
})

test('a refusal still scores the bonus question and the daily challenge', async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await clock($, '59m59s')
  await begin($, 'turn-1')
  await finish($, 'turn-1', 0, { reason: 'refusal', isAborted: false })
  expect(clockLines()).toEqual(['clock miss · said 59m 59s · took 0s'])
  const turn = lastTurn(data)
  expect(turn?.bonusDim).toBe('duration')
  expect(turn?.bonusActual).toBe('<30s')
  const challenges = data.dailyChallenges as Record<string, unknown>[]
  expect(challenges).toHaveLength(1)
  expect(challenges[0]?.isNotTaken).toBe(true)
})

const runTurnForHookLog = async ($: Engine) => {
  await start($)
  await clock($, '59m59s')
  await begin($, 'turn-1')
  await $.turn.complete({
    turnId: 'turn-1',
    answer: 'secret answer text',
    durationMs: 0,
    isAborted: false,
    reason: 'error',
    transcript_path: '/tmp/transcript.jsonl',
    cwd: '/repo',
    last_assistant_message: "You've hit your 5-hour limit",
    error: 'rate_limit',
  } as never)
}

test('with the hook log unset, a turn writes no hook-log file', async ($, on) => {
  const { hookLog, fsWrites, clockLines } = engineBottom(on)
  await runTurnForHookLog($)
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
  expect(fsWrites).toEqual([])
  expect(hookLog.text).toBe('')
})

for (const value of ['', '0', 'false', 'FALSE', 'off', ' no ']) {
  test(`hook log env ${JSON.stringify(value)} writes nothing and creates no file`, async ($, on) => {
    const { hookLog, fsWrites } = engineBottom(on, {}, { hookLog: value })
    await runTurnForHookLog($)
    expect(fsWrites).toEqual([])
    expect(hookLog.text).toBe('')
  })
}

test('a relative hook-log path writes nothing and creates no file', async ($, on) => {
  const { hookLog, fsWrites } = engineBottom(on, {}, { hookLog: 'hook-events.jsonl' })
  await runTurnForHookLog($)
  expect(fsWrites).toEqual([])
  expect(hookLog.text).toBe('')
})

test('an absolute hook-log path writes only the whitelisted fields, never the raw payload', async ($, on) => {
  const path = '/tmp/bet-clock-flow/hook-events.jsonl'
  const { hookLog, writes, fsWrites, clockLines } = engineBottom(on, {}, { hookLog: path })
  await runTurnForHookLog($)
  await $.classic.StopFailure({
    hook_event_name: 'StopFailure',
    error: 'rate_limit',
    error_details: 'do not copy this',
    last_assistant_message: 'secret assistant text',
    cwd: '/repo',
    transcript_path: '/tmp/transcript.jsonl',
  } as never)
  expect(clockLines()).toEqual([INTERRUPTED_LINE])
  expect(writes.includes(path)).toBe(false)
  expect(fsWrites).toEqual([path, path])
  const lines = hookLog.text.trim().split('\n')
  expect(lines).toHaveLength(2)
  const complete = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>
  const failure = JSON.parse(lines[1] ?? '{}') as Record<string, unknown>
  expect(complete.event).toBe('turn.complete')
  expect(complete.reason).toBe('error')
  expect(complete.isAborted).toBe(false)
  expect(complete.durationMs).toBe(0)
  expect(complete.error).toBe('rate_limit')
  expect(typeof complete.timestamp).toBe('string')
  expect(complete.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
  expect(Array.isArray(complete.keys)).toBe(true)
  expect(complete).not.toHaveProperty('answer')
  expect(complete).not.toHaveProperty('transcript_path')
  expect(complete).not.toHaveProperty('cwd')
  expect(complete).not.toHaveProperty('last_assistant_message')
  expect(complete).not.toHaveProperty('turnId')
  expect(failure.event).toBe('classic.StopFailure')
  expect(failure.error).toBe('rate_limit')
  expect(failure).not.toHaveProperty('answer')
  expect(failure).not.toHaveProperty('transcript_path')
  expect(failure).not.toHaveProperty('cwd')
  expect(failure).not.toHaveProperty('last_assistant_message')
  expect(failure).not.toHaveProperty('error_details')
})

test('a hook log at the 256 KiB cap stops appending', async ($, on) => {
  const path = '/tmp/bet-clock-flow/hook-events.jsonl'
  const { hookLog, fsWrites } = engineBottom(on, {}, { hookLog: path })
  hookLog.text = 'a'.repeat(256 * 1024)
  await runTurnForHookLog($)
  expect(hookLog.text).toBe('a'.repeat(256 * 1024))
  expect(fsWrites).toEqual([])
})

test("a subagent's turn neither starts the window again nor ends the bet", async ($, on) => {
  const { time, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '1m')
  await time.advance(15 * SECOND)
  await begin($, 'sub-1', 'agent-1')
  await time.advance(10 * SECOND)
  // 25s into the main turn, 10s into the subagent's: closed.
  expect(await clock($, '2m')).toBe(CLOCK_CLOSED_LINE)
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  expect(clockLines()).toEqual([])
  await finish($, 'turn-1', MINUTE)
  expect(clockLines()).toEqual(['clock hit · said 1m · took 1m'])
})

test("a subagent's turn does not take up a bet placed between turns", async ($, on) => {
  const { clockLines } = engineBottom(on)
  await start($)
  await clock($, '1m')
  await begin($, 'sub-1', 'agent-1')
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  expect(clockLines()).toEqual([])
  await begin($, 'turn-1')
  await finish($, 'turn-1', MINUTE)
  expect(clockLines()).toEqual(['clock hit · said 1m · took 1m'])
})

test("a turn end that is not the bet's turn reveals nothing and keeps nothing", async ($, on) => {
  const { data, clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  await finish($, 'turn-other', 2 * MINUTE)
  expect(clockLines()).toEqual([])
  expect(await lastClockBet(data)).toBeUndefined()
})

test('/files and /clock in one turn: each reveals its own line and both are saved', async ($, on) => {
  const { data, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await $.command.run({ command: 'files', args: 'src/a.ts', text: '/files src/a.ts' } as never)
  await clock($, '2m')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' })
  await finish($, 'turn-1', 101 * SECOND)
  expect(logged).toContain('files hit 1/1 · src/a.ts ✓')
  expect(logged).toContain('clock hit · said 2m · took 1m 41s')
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })
  expect(record.calls.at(-1)?.files).toEqual({ said: ['src/a.ts'], hit: ['src/a.ts'] })
  expect(record.calls.at(-1)?.clock).toEqual({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true })
})

test('an interrupted turn still reveals /files, while /clock scores nothing', async ($, on) => {
  const { data, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await $.command.run({ command: 'files', args: 'src/a.ts', text: '/files src/a.ts' } as never)
  await clock($, '2m')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(logged).toContain(NO_EDITS_LINE)
  expect(logged).toContain(INTERRUPTED_LINE)
  const turn = lastTurn(data)
  expect(turn?.filesBet).toEqual({ said: ['src/a.ts'], hit: [], isUnscored: true })
  expect(turn !== undefined && 'clockBet' in turn).toBe(false)
})

test('the stop line fits 80 columns with its lead, for a 60m bet on a long turn', async ($, on) => {
  const { clockLines } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '60m')
  await finish($, 'turn-1', 10 * 60 * MINUTE + 59 * SECOND)
  await begin($, 'turn-2')
  await clock($, '59m59s')
  await finish($, 'turn-2', 1_000 * 24 * 60 * MINUTE + 1 * SECOND)
  expect(clockLines()).toEqual(['clock miss · said 60m · took 600m 59s', 'clock miss · said 59m 59s · took 1440000m 1s'])
  for (const line of clockLines()) expect(cols(LOG_LEAD + line) <= lineBudget(80)).toBe(true)
})

test('a store that will not take the write still reveals the bet and ends the turn', async ($, on) => {
  const { state, clockLines, logged } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  state.failWrites = true
  await finish($, 'turn-1', 2 * MINUTE)
  expect(clockLines()).toEqual(['clock hit · said 2m · took 2m'])
  expect(logged).toContain("couldn't save that turn")
})

test('a store that cannot be read still reveals the bet and writes nothing over it', async ($, on) => {
  const { data, state, clockLines, writes } = engineBottom(on, {
    turns: [{ turnId: 'old', at: 1, durationMs: 1, files: 0, filesBucket: '0', toolCalls: 0, isAborted: false }],
  })
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  state.failReads = true
  const before = writes.length
  await finish($, 'turn-1', 4 * MINUTE)
  expect(clockLines()).toEqual(['clock miss · said 2m · took 4m'])
  expect(writes.length).toBe(before)
  expect((data.turns as unknown[]).length).toBe(1)
})

test('the bet is saved under the turns key only, beside the history another window wrote', async ($, on) => {
  const other = { turnId: 'w2', at: 1, durationMs: 1, files: 0, filesBucket: '0', toolCalls: 0, isAborted: false }
  const { data, writes } = engineBottom(on, { turns: [other] })
  await start($)
  await begin($, 'turn-1')
  await clock($, '45s')
  const before = writes.length
  await finish($, 'turn-1', 45 * SECOND)
  // The turn's record and today's challenge, as on any turn: no key of its own.
  expect(writes.slice(before).filter(key => key !== 'dailyChallenges')).toEqual(['turns'])
  expect(Object.keys(data).sort()).toEqual(['dailyChallenges', 'extrasFrom', 'turns'])
  expect((data.turns as { turnId: string }[]).map(one => one.turnId)).toEqual(['w2', 'turn-1'])
  expect(await lastClockBet(data)).toEqual({ saidMs: 45 * SECOND, tookMs: 45 * SECOND, hit: true })
})

test('a /clock bet leaves the confidence bet, the file count, the duration bonus and the challenge as they were', async ($, on) => {
  const { data } = engineBottom(on)
  await start($)
  await begin($, 'turn-1')
  await clock($, '2m')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' })
  await finish($, 'turn-1', 101 * SECOND)
  const turn = lastTurn(data)
  expect(turn?.durationMs).toBe(101 * SECOND)
  expect(turn?.files).toBe(1)
  expect(turn?.filesBucket).toBe('1')
  expect(turn?.saidConfidence).toBeUndefined()
  // The first turn's bonus question is the duration one, scored off the same duration.
  expect(turn?.bonusDim).toBe('duration')
  expect(turn?.bonusActual).toBe('>90s')
  expect(turn?.saidBonus).toBeUndefined()
  const challenges = data.dailyChallenges as Record<string, unknown>[]
  expect(challenges).toHaveLength(1)
  expect(challenges[0]?.isNotTaken).toBe(true)
})
