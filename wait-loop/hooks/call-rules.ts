import type { ExitColor } from '../types'

/**
 * How a Bash call came out, word for word from bet-on-your-agent's
 * hooks/call.ts (bet-green, #135 and #136): which calls never ran, and how a
 * call that ran exited. wait-loop installs on its own and `claude plugin
 * test` cannot read a file outside this plugin's folder, so the rules are
 * copied, not imported. tests/same-rules.mjs checks that every block below
 * still appears in bet-on-your-agent/hooks/call.ts. Change them there first.
 */

/**
 * A Bash call's `tool.call` result, loosely: only the fields these rules
 * read, so a test can hand in any shape. The engine's own result fits it.
 */
export type BashRan = {
  deny?: string
  isError?: boolean
  result?: unknown
  text?: string
}

/**
 * How Claude Code words a Bash call it refused before running it. Such a
 * call comes back as a tool error, not a deny:
 * `{ isError: true, result: 'Error: <text>', text: '<text>' }`.
 *
 * Verified live on Claude Code 2.1.319 and 2.1.346: the person pressing No
 * at the permission prompt, a hook in the user's settings that blocks the
 * call (`PreToolUse:Bash hook error: [<command>]: <reason>`), and a
 * permission deny rule (`Permission to use
 * Bash with command <cmd> has been denied.`). The last pattern is the
 * general shape of that wording, for any tool, a command over several lines
 * included. A refusal worded any other way is not recognized: it counts as a
 * command that failed, red.
 */
export const REFUSAL_PATTERNS: readonly RegExp[] = [
  /^The user doesn['’]t want to proceed with this tool use/,
  /^Permission to use Bash with command [\s\S]* has been denied/,
  /^PreToolUse:Bash hook error/,
  /^Permission (to use|for) .* denied/is,
]

/**
 * Whether a Bash call was refused before it ran, by the person or by a
 * permission rule: an error worded as REFUSAL_PATTERNS words it. Read off
 * `text`, or off a string `result` with its leading `Error: ` dropped.
 */
export const isRefusal = (ran: BashRan): boolean => {
  if (ran.isError !== true) return false
  const stored = typeof ran.result === 'string' ? ran.result.replace(/^Error: /, '') : undefined

  return [ran.text, stored].some(said => typeof said === 'string' && REFUSAL_PATTERNS.some(pattern => pattern.test(said)))
}

/**
 * Whether a Bash call ran: no hook denied it, an empty reason included, and
 * neither the person nor a permission rule refused it. Only a call that ran
 * closes `/call`, and only one that ran can be the turn's last command.
 */
export const bashDidRun = (ran: BashRan): boolean => ran.deny === undefined && !isRefusal(ran)

const isSet = (value: unknown): boolean => typeof value === 'string' && value !== ''

/**
 * How a Bash call that ran exited, by its result, or undefined when the
 * result does not tell.
 *
 * Green is exit 0: a Bash record, not interrupted, with no
 * `returnCodeInterpretation`. Red is any other exit: a tool error (core's
 * `Exit code N`, or a spawn or input error), an interrupted command, or an
 * exit Claude Code does not call an error but explains, such as grep's `No
 * matches found` for exit 1. Exit 0 never has an explanation.
 *
 * Undefined for a call that did not run, for a command moved to the
 * background (it is still running, so its exit is not known yet), and for a
 * result that is not a Bash record. These rules do not guess.
 */
export const bashOutcome = (ran: BashRan): ExitColor | undefined => {
  if (!bashDidRun(ran)) return undefined
  if (ran.isError === true) return 'red'
  const { result } = ran
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return undefined
  const { interrupted, returnCodeInterpretation, backgroundTaskId } = result as Record<string, unknown>
  if (isSet(backgroundTaskId) || typeof interrupted !== 'boolean') return undefined

  return interrupted || isSet(returnCodeInterpretation) ? 'red' : 'green'
}
