import type { EngineInterface, Register } from 'claude-code'

import { bashOutcome } from './call-rules'
import { EMPTY, noteRun, OFF_LINE, ON_LINE, parseToggle, statusFor, USAGE, type LoopCount } from './loop'

/** The one stored value: true after `/wait-loop off`. Absent is on. */
const DISABLED_KEY = 'disabled'

/**
 * Memory for one `register` call, passed to the top-level helpers because
 * `$` may only be handed to one. `count` is this turn's, and goes when the
 * next main-loop turn starts. `isOff` is undefined until the store is read.
 * `columns` is the width a `/wait-loop` reply was last drawn at. Until one
 * is, the line fits loop.ts's DEFAULT_COLUMNS.
 */
type Memory = { count: LoopCount; isOff: boolean | undefined; columns: number | undefined }

/** Whether `/wait-loop off` is in force. A store that cannot be read is on. */
const isOff = async ($: EngineInterface, memory: Memory): Promise<boolean> => {
  if (memory.isOff === undefined) {
    const stored = await $.store.get(DISABLED_KEY).catch(() => undefined)
    memory.isOff = stored === true
  }

  return memory.isOff
}

/** Draws this turn's count on the status line, or clears it. Never throws. */
const show = ($: EngineInterface, memory: Memory): void => {
  try {
    $.ui.status(statusFor(memory.count, memory.columns))
  } catch {
    // Only the line is lost. The count is still right.
  }
}

/** One `/wait-loop`: the reply, and the switch set or left as it was. */
const toggle = async ($: EngineInterface, memory: Memory, args: unknown): Promise<string> => {
  const said = parseToggle(args)
  if (said === undefined) return USAGE
  memory.isOff = said === 'off'
  // Either way the count starts again from nothing: off forgets it, and on counts from now.
  memory.count = EMPTY
  show($, memory)
  await $.store.set(DISABLED_KEY, said === 'off').catch(() => undefined)

  return said === 'on' ? ON_LINE : OFF_LINE
}

/** One of Claude's own Bash calls came back: count it, and redraw. Never throws. */
const noteBash = async ($: EngineInterface, memory: Memory, command: unknown, ran: unknown): Promise<void> => {
  try {
    if (typeof command !== 'string' || (await isOff($, memory))) return
    const before = memory.count
    memory.count = noteRun(memory.count, command, bashOutcome(ran as Parameters<typeof bashOutcome>[0]))
    if (memory.count !== before) show($, memory)
  } catch {
    // A count that could not be taken is a call not counted. The call's result is untouched.
  }
}

/** A main-loop turn starts: the last turn's count, and its line, go. */
const beginTurn = ($: EngineInterface, memory: Memory): void => {
  memory.count = EMPTY
  show($, memory)
}

export const register: Register = on => {
  const memory: Memory = { count: EMPTY, isOff: undefined, columns: undefined }

  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'wait-loop',
        description: 'Turn the repeated failing command report on or off',
        argumentHint: 'on|off',
        immediate: true,
      })
    } catch {
      // The command is registered again on the next start. Counting still runs.
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  /** `/wait-loop` answers here, mid-turn too, and does not start a turn. */
  on('command.run', { command: 'wait-loop' }, async ($, e) => {
    const cols = (e as { presentation?: { columns?: unknown } }).presentation?.columns
    if (typeof cols === 'number' && cols > 0) memory.columns = cols

    return { text: await toggle($, memory, e.args) }
  })

  /**
   * Claude's own Bash calls only: a subagent's carries an agentId. The result
   * goes back exactly as it came. wait-loop never denies or changes a call.
   */
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId === undefined) await noteBash($, memory, e.command, ran)

    return ran
  }).catch(($, e, next) => next(e))

  /**
   * A main-loop turn starts. A subagent's turn is not one of yours, and
   * resets nothing. The line from the turn before stays up until here, so a
   * loop is still shown after Claude stops.
   */
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) beginTurn($, memory)

    return next(e)
  }).catch(($, e, next) => next(e))
}
