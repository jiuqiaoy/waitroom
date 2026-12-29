import type { EngineInterface } from 'claude-code'

import { storeRoot } from './store-file'

/**
 * Keeps two sessions that finish a turn together from losing one of them.
 *
 * `$.store.set` replaces the whole turn history. A turn another session saved
 * after this one read the history, and before it wrote it back, would be
 * gone. So one session at a time reads, adds its turn and writes.
 *
 * The lock is a directory of this mod's own, beside the store files. `mkdir`
 * makes it for one session and fails for the others.
 *
 * It is never the engine's own `<path>.lock`. The engine takes that inside
 * each `$.store.set`, so a hook that holds it blocks its own save: on Claude
 * Code 2.1.319 and 2.1.358 the set fails after about 0.7s.
 * `repairPluginStore` leaves that directory alone too.
 *
 * Nor is it `$.store.set` with `ifVersion`. 2.1.319 ignores that option and
 * writes anyway. 2.1.358 honors it, but keeps the version in the store file,
 * so the file's bytes would change on every turn.
 */

const LOCK_NAME = 'bet-on-your-agent.turns.lock'

/**
 * A lock older than this was left by a session that ended during its save.
 * A save takes milliseconds, and stays under 2s even when the engine waits
 * out its own lock on both of the writes made here.
 */
export const LOCK_STALE_MS = 5_000
/**
 * How long a session waits for the lock. Longer than LOCK_STALE_MS, so a lock
 * left a moment ago is still removed within the wait. Shorter than the 10s a
 * hook has, since a sleep counts toward those.
 */
export const LOCK_WAIT_MS = 6_000
const LOCK_POLL_MS = 50
/** Failed tries in a row with no lock there to see, before taking it that none can be made. */
const LOCK_MISSES = 5
/** A disk that does not answer must not hold the end of the turn. */
const COMMAND_TIMEOUT_MS = 2_000

type Lock = { path: string; takenAt: number }

/**
 * How the work ran: `held` with the lock; `busy` without it, because other
 * sessions kept it for the whole wait; `none` without it, because `mkdir`
 * can't run or can't write there.
 */
export type TurnLock = 'held' | 'busy' | 'none'

/**
 * Runs `work` while no other session holds the lock, waiting up to `waitMs`.
 *
 * It runs without the lock when that can't be had, because a turn is worth
 * saving either way. Nothing keeps two sessions apart then, so the caller
 * looks again afterwards. After `busy` that matters most: sessions that waited
 * together give up together.
 */
export async function underTurnLock(
  $: EngineInterface,
  work: () => Promise<void>,
  waitMs: number = LOCK_WAIT_MS,
): Promise<TurnLock> {
  const lock = await takeLock($, waitMs).catch(() => 'none' as const)
  try {
    await work()
  } finally {
    if (typeof lock === 'object') await releaseLock($, lock).catch(() => undefined)
  }

  return typeof lock === 'object' ? 'held' : lock
}

async function takeLock($: EngineInterface, waitMs: number): Promise<Lock | 'busy' | 'none'> {
  const root = await storeRoot($)
  if (root === undefined) return 'none'
  const path = `${root}/store/${LOCK_NAME}`
  const from = await $.clock.now()
  let misses = 0
  while (misses < LOCK_MISSES) {
    const now = await $.clock.now()
    if (await makeDir($, path)) return { path, takenAt: now }
    const madeAt = await dirMadeAt($, path)
    if (madeAt === undefined) {
      // Released between the two calls, or it can't be made here at all.
      misses++
      continue
    }
    misses = 0
    if (now - madeAt > LOCK_STALE_MS && (await removeStale($, path, madeAt))) continue
    if (now - from >= waitMs) return 'busy'
    await $.clock.sleep(LOCK_POLL_MS)
  }

  return 'none'
}

async function releaseLock($: EngineInterface, lock: Lock): Promise<void> {
  // Held this long, it counts as stale: another session may have removed it
  // and made its own at the same path, which is not this one's to remove.
  if ((await $.clock.now()) - lock.takenAt > LOCK_STALE_MS) return
  await removeDir($, lock.path)
}

/**
 * Removes a lock its session left behind, and answers whether it is gone.
 *
 * Two sessions can find the same one. The slower must not remove the lock the
 * faster has just made in its place, so one at a time gets to remove it, and
 * only after a second look says it is still the lock that was found.
 */
async function removeStale($: EngineInterface, path: string, madeAt: number): Promise<boolean> {
  const claim = `${path}.stale`
  if (!(await makeDir($, claim))) {
    // Another session is at it, or ended while it was.
    const claimedAt = await dirMadeAt($, claim)
    if (claimedAt !== undefined && (await $.clock.now()) - claimedAt > LOCK_STALE_MS) await removeDir($, claim)

    return false
  }
  try {
    return (await dirMadeAt($, path)) === madeAt && (await removeDir($, path))
  } finally {
    await removeDir($, claim)
  }
}

/** Whether this call made the directory. False when it was already there. */
async function makeDir($: EngineInterface, path: string): Promise<boolean> {
  return (await $.process.run(['mkdir', path], { timeoutMs: COMMAND_TIMEOUT_MS })).exitCode === 0
}

async function removeDir($: EngineInterface, path: string): Promise<boolean> {
  return (await $.process.run(['rmdir', path], { timeoutMs: COMMAND_TIMEOUT_MS })).exitCode === 0
}

/** When the directory was made, or undefined when it is not there. Nothing is put in it, so its date never moves. */
async function dirMadeAt($: EngineInterface, path: string): Promise<number | undefined> {
  return $.fs.stat(path).then(
    found => found.mtimeMs,
    () => undefined,
  )
}
