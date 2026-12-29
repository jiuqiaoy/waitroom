/**
 * Two sessions that finish a turn at the same moment, over one store.
 *
 * The store, the disk and the clock are answered by the test, and each answer
 * takes a moment of that clock, as a real one does. Two turns that finish
 * together so overlap the same way on every run. The disk is what the two
 * share besides the store: `mkdir` makes a directory for one caller alone,
 * and says so to the rest, as it does on Linux and macOS. Nothing is run,
 * and no real store is opened.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine, MockClock } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { LOCK_STALE_MS, LOCK_WAIT_MS } from '../hooks/turn-lock'

const CONFIG = '/tmp/bet-turn-lock'
const STORE_DIR = `${CONFIG}/plugins/store`
const LOCK = `${STORE_DIR}/bet-on-your-agent.turns.lock`
const NOT_SAVED = "couldn't save that turn"

type Turn = { turnId: string } & Record<string, unknown>

const ran = (exitCode: number, stderr = '') => ({
  value: { exitCode, stdout: '', stderr, isStdoutTruncated: false, isStderrTruncated: false },
})

const saved = (turnId: string): Turn => ({
  turnId,
  at: 1,
  durationMs: 1000,
  files: 0,
  filesBucket: '0',
  toolCalls: 0,
  isAborted: false,
})

/** The store and the disk both sessions use. `START` is far from 0, so an age is never negative by accident. */
const START = 1_000_000

const sharedWorld = (on: On, turns: unknown = []) => {
  const clock = mock.clock(on, { now: START })
  const data: Record<string, unknown> = { extrasFrom: '1900-01-01', turns }
  /** Each directory on the shared disk, and when it was made. */
  const dirs = new Map<string, number>()
  const logged: string[] = []
  /** Every directory made or removed, in order, and every key written, with whether the lock was held. */
  const commands: string[] = []
  const writes: { key: string; isLocked: boolean }[] = []
  const state = {
    failReads: false,
    failWrites: false,
    /** `mkdir` is not there to run. */
    noMkdir: false,
    /** `mkdir` runs and is refused, as in a folder this session may not write to. */
    refuseMkdir: false,
    /** Other sessions pass the lock among themselves: whenever this one looks, it was made just now. */
    isLockBusy: false,
  }
  on('env.get', ($, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? CONFIG : undefined }))
  on('fs.exists', ($, e) => ({ value: dirs.has(e.path) }))
  on('session.root', () => ({ value: '/repo' }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('fs.stat', async ($, e) => {
    const madeAt = dirs.get(e.path)
    await clock.sleep(1)
    if (madeAt === undefined) throw new Error('ENOENT')

    return { value: { kind: 'dir' as const, size: 4096, mtimeMs: state.isLockBusy ? clock.now() : madeAt, isLink: false, version: 1 } }
  })
  on('store.get', async ($, e) => {
    if (state.failReads) throw new Error('EIO: store unreadable for a moment')
    const value = data[e.key]
    await clock.sleep(1)

    return { value }
  })
  on('store.set', async ($, e) => {
    await clock.sleep(1)
    if (state.failWrites) throw new Error('EROFS: store will not take the write')
    writes.push({ key: e.key, isLocked: dirs.has(LOCK) })
    data[e.key] = e.value

    return { value: undefined }
  })
  on('process.run', async ($, e) => {
    const [command, path = ''] = e.argv
    if (command !== 'mkdir' && command !== 'rmdir') return ran(0)
    if (state.noMkdir) throw new Error('failed to start: ENOENT: Executable not found in $PATH: "mkdir"')
    commands.push(`${command} ${path}`)
    await clock.sleep(1)
    if (state.refuseMkdir) return ran(1, 'Permission denied')
    if (command === 'rmdir') return dirs.delete(path) ? ran(0) : ran(1, 'No such file or directory')
    if (dirs.has(path)) return ran(1, 'File exists')
    dirs.set(path, clock.now())

    return ran(0)
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.log', ($, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('tool.call', { tool: 'Bash' }, () => ({ result: { stdout: '', stderr: '', interrupted: false }, text: '' }) as never)
  on('turn.complete', ($, e) => ({ text: e.answer }))

  return { clock, commands, data, dirs, logged, state, writes, turnIds: () => (data.turns as Turn[]).map(one => one.turnId) }
}

const finish = ($: Engine, turnId: string) =>
  $.turn.complete({ turnId, answer: 'done', durationMs: 1000, isAborted: false, reason: 'answer' })

/** Moves the clock on until the work is done, and answers how long that took on it. A long wait moves in bigger steps. */
const until = async (clock: MockClock, work: Promise<unknown>, stepMs = 1, limitMs = 20_000): Promise<number> => {
  const from = clock.now()
  let isDone = false
  const ended = work.finally(() => {
    isDone = true
  })
  await clock.settle()
  while (!isDone && clock.now() - from < limitMs) await clock.advance(stepMs)
  if (!isDone) throw new Error(`still not done after ${limitMs}ms`)
  await ended

  return clock.now() - from
}

test('two sessions that finish a turn at the same moment both keep it', async ($, on) => {
  const { clock, dirs, logged, turnIds } = sharedWorld(on, [saved('before')])
  await until(clock, Promise.all([finish($, 'session-a'), finish($, 'session-b')]))

  expect([...turnIds()].sort()).toEqual(['before', 'session-a', 'session-b'])
  expect(logged).not.toContain(NOT_SAVED)
  expect([...dirs.keys()]).toEqual([])
})

test('six sessions that finish together all keep their turn', async ($, on) => {
  const { clock, dirs, turnIds } = sharedWorld(on)
  const names = ['a', 'b', 'c', 'd', 'e', 'f']
  const took = await until(clock, Promise.all(names.map(name => finish($, name))))

  expect([...turnIds()].sort()).toEqual(names)
  expect(took).toBeLessThan(LOCK_WAIT_MS)
  expect([...dirs.keys()]).toEqual([])
})

test('every bet on a turn is kept when another session finishes with it', async ($, on) => {
  const { clock, data, turnIds } = sharedWorld(on)
  const bet = (command: string, args: string) => $.command.run({ command, args, text: `/${command} ${args}` } as never)
  const place = async () => {
    await $.turn.start({ text: 'fix the build', turnId: 'with-bets' })
    await bet('files', 'src/a.ts')
    await bet('clock', '10s')
    await bet('call', 'green')
    await bet('ask', 'solo')
    await $.tool.call({ tool: 'Bash', command: 'true' })
  }
  await until(clock, place())
  await until(clock, Promise.all([finish($, 'with-bets'), finish($, 'other-session')]))

  expect([...turnIds()].sort()).toEqual(['other-session', 'with-bets'])
  expect((data.turns as Turn[]).find(one => one.turnId === 'with-bets')).toMatchObject({
    filesBet: { said: ['src/a.ts'], hit: [], isUnscored: true },
    clockBet: { saidMs: 10_000, tookMs: 1000, hit: true },
    greenBet: { said: 'green', last: 'green', hit: true },
    askBet: { said: 'solo', asked: 0, hit: true },
  })
})

test('a turn waits for a session that is saving, then reads what it saved', async ($, on) => {
  const { clock, data, dirs, turnIds, writes } = sharedWorld(on, [saved('before')])
  dirs.set(LOCK, START)
  const mine = finish($, 'mine')
  await clock.settle()
  await clock.advance(1000)
  expect(writes).toEqual([])

  data.turns = [saved('before'), saved('theirs')]
  dirs.delete(LOCK)
  expect(await until(clock, mine)).toBeLessThan(200)
  expect(turnIds()).toEqual(['before', 'theirs', 'mine'])
  expect([...dirs.keys()]).toEqual([])
})

test('a lock left long ago is removed without a wait', async ($, on) => {
  const { clock, dirs, turnIds } = sharedWorld(on)
  dirs.set(LOCK, START - LOCK_STALE_MS - 1000)

  expect(await until(clock, finish($, 'mine'))).toBeLessThan(100)
  expect(turnIds()).toEqual(['mine'])
  expect([...dirs.keys()]).toEqual([])
})

test('a lock left a moment ago is removed once it is stale, within the wait', async ($, on) => {
  const { clock, dirs, turnIds, writes } = sharedWorld(on)
  dirs.set(LOCK, START)
  const took = await until(clock, finish($, 'mine'), 50)

  expect(took).toBeGreaterThan(LOCK_STALE_MS)
  expect(took).toBeLessThan(LOCK_STALE_MS + 500)
  expect(turnIds()).toEqual(['mine'])
  expect(writes).toEqual([{ key: 'turns', isLocked: true }])
  expect([...dirs.keys()]).toEqual([])
})

test('two sessions that find the same left lock both keep their turn, however close they come', async ($, on) => {
  const { clock, data, dirs, turnIds, writes } = sharedWorld(on)
  for (let apart = 0; apart <= 8; apart++) {
    data.turns = []
    dirs.clear()
    dirs.set(LOCK, clock.now() - LOCK_STALE_MS - 1000)
    const first = finish($, `first-${apart}`)
    await clock.settle()
    await clock.advance(apart)
    await until(clock, Promise.all([first, finish($, `second-${apart}`)]))

    expect([...turnIds()].sort(), `${apart}ms apart`).toEqual([`first-${apart}`, `second-${apart}`])
    expect([...dirs.keys()], `${apart}ms apart`).toEqual([])
  }
  expect(writes.every(one => one.isLocked)).toBe(true)
})

test('a session that ended while removing a left lock does not keep it there', async ($, on) => {
  const { clock, dirs, turnIds, writes } = sharedWorld(on)
  dirs.set(LOCK, START - 60_000)
  dirs.set(`${LOCK}.stale`, START - 50_000)

  expect(await until(clock, finish($, 'mine'))).toBeLessThan(200)
  expect(turnIds()).toEqual(['mine'])
  expect(writes).toEqual([{ key: 'turns', isLocked: true }])
  expect([...dirs.keys()]).toEqual([])
})

test('sessions that give up on the lock together still both keep their turn', async ($, on) => {
  const { clock, dirs, state, turnIds, writes } = sharedWorld(on, [saved('before')])
  dirs.set(LOCK, START)
  state.isLockBusy = true
  const took = await until(clock, Promise.all([finish($, 'session-a'), finish($, 'session-b')]), 50)

  // Each wrote over the other's read once. The one that was lost is back before its hook ends.
  expect(writes).toHaveLength(3)
  expect([...turnIds()].sort()).toEqual(['before', 'session-a', 'session-b'])
  expect(took).toBeLessThan(9000)
})

test('when the lock never comes free the turn is saved anyway, and the lock is left to its owner', async ($, on) => {
  const { clock, dirs, logged, state, turnIds } = sharedWorld(on, [saved('before')])
  dirs.set(LOCK, START)
  state.isLockBusy = true
  const took = await until(clock, finish($, 'mine'), 50)

  expect(took).toBeGreaterThan(LOCK_WAIT_MS - 1)
  expect(took).toBeLessThan(LOCK_WAIT_MS + 1500)
  expect(turnIds()).toEqual(['before', 'mine'])
  expect(logged).not.toContain(NOT_SAVED)
  expect(dirs.has(LOCK)).toBe(true)
})

test('a turn saved without the lock, then written over, is added back before the turn ends', async ($, on) => {
  const { clock, data, dirs, state, turnIds, writes } = sharedWorld(on, [saved('before')])
  dirs.set(LOCK, START)
  state.isLockBusy = true
  const mine = finish($, 'mine')
  while (writes.length === 0) await clock.advance(50)
  // The session that held the lock had read the history before this turn was in it.
  data.turns = [saved('before'), saved('theirs')]
  state.isLockBusy = false
  dirs.delete(LOCK)
  await until(clock, mine, 50)

  expect(turnIds()).toEqual(['before', 'theirs', 'mine'])
  expect([...dirs.keys()]).toEqual([])
})

test('a turn an older copy of the mod writes over is added back, under the lock', async ($, on) => {
  const { clock, data, turnIds, writes } = sharedWorld(on, [saved('before')])
  await until(clock, finish($, 'mine'))
  data.turns = [saved('before'), saved('older-copy')]
  await clock.advance(2000)

  expect(turnIds()).toEqual(['before', 'older-copy', 'mine'])
  expect(writes).toEqual([
    { key: 'turns', isLocked: true },
    { key: 'turns', isLocked: true },
  ])
})

test('where mkdir is missing or refused, the turn is saved without a wait', async ($, on) => {
  const { clock, dirs, logged, state, turnIds } = sharedWorld(on)
  state.noMkdir = true
  expect(await until(clock, finish($, 'missing'))).toBeLessThan(50)
  state.noMkdir = false
  state.refuseMkdir = true
  expect(await until(clock, finish($, 'refused'))).toBeLessThan(50)

  expect(turnIds()).toEqual(['missing', 'refused'])
  expect(logged).not.toContain(NOT_SAVED)
  expect([...dirs.keys()]).toEqual([])
})

test('a history that cannot be read is left as it is, and the lock is let go', async ($, on) => {
  const { clock, data, dirs, logged, state, turnIds, writes } = sharedWorld(on, [saved('before')])
  state.failReads = true
  await until(clock, finish($, 'unread'))
  await clock.advance(2000)
  expect(writes).toEqual([])
  expect(data.turns).toEqual([saved('before')])
  expect(logged.filter(line => line === NOT_SAVED)).toHaveLength(1)
  expect([...dirs.keys()]).toEqual([])

  state.failReads = false
  await until(clock, finish($, 'next'))
  expect(turnIds()).toEqual(['before', 'next'])
})

test('a history that is not a list is left as it is, and the lock is let go', async ($, on) => {
  const { clock, data, dirs, writes } = sharedWorld(on, { not: 'a list' })
  await until(clock, finish($, 'mine'))
  await clock.advance(2000)

  expect(writes).toEqual([])
  expect(data.turns).toEqual({ not: 'a list' })
  expect([...dirs.keys()]).toEqual([])
})

test('a write that fails lets the lock go, and the next turn saves', async ($, on) => {
  const { clock, dirs, logged, state, turnIds } = sharedWorld(on, [saved('before')])
  state.failWrites = true
  await until(clock, finish($, 'refused'))
  expect(logged).toContain(NOT_SAVED)
  expect(turnIds()).toEqual(['before'])
  expect([...dirs.keys()]).toEqual([])

  state.failWrites = false
  await until(clock, finish($, 'next'))
  expect(turnIds()).toEqual(['before', 'next'])
})

test('one session alone stores the same bytes as before the lock, in one write a turn', async ($, on) => {
  const { clock, commands, data, writes } = sharedWorld(on, [])
  await until(clock, finish($, 'one'))
  await clock.set(START + 5000)
  await until(clock, finish($, 'two'))
  await clock.advance(5000)
  // `at` is when the turn ended on the test's clock. Everything else is what 0.10.1 stored, byte for byte.
  const at = (data.turns as { at: number }[]).map(one => one.at)

  expect(JSON.stringify(data)).toBe(
    '{"extrasFrom":"1900-01-01","turns":[' +
      `{"turnId":"one","at":${at[0]},"durationMs":1000,"files":0,"filesBucket":"0","toolCalls":0,"isAborted":false},` +
      `{"turnId":"two","at":${at[1]},"durationMs":1000,"files":0,"filesBucket":"0","toolCalls":0,"isAborted":false}]}`,
  )
  expect(writes.map(one => one.key)).toEqual(['turns', 'turns'])
  // Only the turn lock is made and removed, never the engine's `<path>.lock`.
  expect(commands).toEqual([`mkdir ${LOCK}`, `rmdir ${LOCK}`, `mkdir ${LOCK}`, `rmdir ${LOCK}`])
})
