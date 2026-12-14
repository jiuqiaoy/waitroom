/**
 * wait-loop: say when Claude keeps re-running the same failing command (#137).
 *
 * The rules alone, with no engine: when two commands are the same, how one
 * turn's failures are counted, and the line the status line shows.
 * register.ts wires them to the Bash tool, the turn and `/wait-loop`.
 */

import type { ExitColor } from '../types'

/** The failure that shows the line: the third in a row of one command. */
export const LOOP_AT = 3

/** Assumed terminal width when the hook has not seen one. */
export const DEFAULT_COLUMNS = 80

/**
 * Columns Claude Code keeps off the right edge of a line, as
 * bet-on-your-agent measured it: a line is fitted to the width minus 4.
 */
export const WIDTH_MARGIN = 4

/** What Claude Code draws ahead of this plugin's status line, as seen on 2.1.319 and 2.1.346. */
export const STATUS_LEAD = '  ⚠ wait-loop: '

export const USAGE = '/wait-loop on|off · reports repeated failing commands'

export const ON_LINE = 'wait-loop on · reports repeated failing commands'

export const OFF_LINE = 'wait-loop off · /wait-loop on to turn it back on'

/** `on` or `off`, in any case, spaces around it dropped; undefined for the usage line. */
export const parseToggle = (args: unknown): 'on' | 'off' | undefined => {
  if (typeof args !== 'string') return undefined
  const typed = args.trim().toLowerCase()

  return typed === 'on' || typed === 'off' ? typed : undefined
}

/** A command as wait-loop compares it: trimmed, each run of whitespace one space. */
export const sameCommand = (command: string): string => command.trim().replace(/\s+/g, ' ')

/**
 * One turn's count. `runs` is each command's failures in a row, in the
 * order each one last failed, oldest first. A command that passes leaves it.
 */
export type LoopCount = { runs: ReadonlyArray<readonly [command: string, failures: number]> }

export const EMPTY: LoopCount = { runs: [] }

/**
 * The count after one of Claude's own Bash calls came back. Red adds one to
 * that command and makes it the latest. Green clears that command. A call
 * that did not run, a background command and a result of unknown shape
 * (`undefined`) change nothing. An empty command is not counted.
 */
export const noteRun = (count: LoopCount, command: string, outcome: ExitColor | undefined): LoopCount => {
  const key = sameCommand(command)
  if (outcome === undefined || key === '') return count
  const before = count.runs.find(([one]) => one === key)?.[1] ?? 0
  const others = count.runs.filter(([one]) => one !== key)
  if (outcome === 'green') return before === 0 ? count : { runs: others }

  return { runs: [...others, [key, before + 1]] }
}

/** The command to report: the latest one to fail that has failed LOOP_AT times in a row or more. */
export const loopOf = (count: LoopCount): { command: string; failures: number } | undefined => {
  for (let at = count.runs.length - 1; at >= 0; at -= 1) {
    const one = count.runs[at]
    if (one !== undefined && one[1] >= LOOP_AT) return { command: one[0], failures: one[1] }
  }

  return undefined
}

/** Usable columns: the terminal width minus WIDTH_MARGIN. */
export const lineBudget = (columns: number = DEFAULT_COLUMNS): number => Math.max(1, columns - WIDTH_MARGIN)

/**
 * Drawn two columns wide by Claude Code's transcript, as bet-on-your-agent
 * found for its marks, and `⚠` in the lead, counted wide to be safe.
 */
const WIDE_MARKS = new Set(['●', '✓', '✗', '…', '⚠'])

/** Terminal columns: wide characters, and the marks counted wide. */
export const columnsOf = (text: string): number => {
  let columns = 0
  for (const char of text) columns += WIDE_MARKS.has(char) || (char.codePointAt(0) ?? 0) >= 0x2e80 ? 2 : 1

  return columns
}

/**
 * The status text, without the lead Claude Code draws: `npm test failed 3×
 * this turn`. Fitted with that lead to `lineBudget(columns)`, one column to
 * spare. Only the command is cut, with an ellipsis at its end. The count and
 * `this turn` always stay, even when nothing of the command is left but `…`.
 */
export const loopLine = (command: string, failures: number, columns: number = DEFAULT_COLUMNS): string => {
  const tail = ` failed ${failures}× this turn`
  const room = lineBudget(columns) - columnsOf(STATUS_LEAD) - columnsOf(tail) - 1
  if (columnsOf(command) <= room) return `${command}${tail}`
  let kept = ''
  for (const char of command) {
    if (columnsOf(`${kept}${char}…`) > room) break
    kept += char
  }

  return `${kept.replace(/ +$/, '')}…${tail}`
}

/** What the status line says for this count, or undefined to clear it. */
export const statusFor = (count: LoopCount, columns: number = DEFAULT_COLUMNS): string | undefined => {
  const found = loopOf(count)

  return found === undefined ? undefined : loopLine(found.command, found.failures, columns)
}
