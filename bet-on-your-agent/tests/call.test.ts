/**
 * bet-green's own rules, without the engine: which `/call` arguments make a
 * bet, which Bash calls ran and how each one exited, how a bet is scored, and
 * the line printed when the turn stops.
 *
 * The results below are the shapes Claude Code 2.1.319 and 2.1.346 gave
 * live, the same on both, cut to the fields that matter.
 */

import { expect, test } from 'claude-code/testing'

import {
  bashDidRun,
  bashOutcome,
  CALL_CLOSED_LINE,
  CALL_USAGE,
  callAcceptedLine,
  callRevealLine,
  isRefusal,
  NO_BASH_LINE,
  parseCallBet,
  scoreCallBet,
} from '../hooks/call'
import { INTERRUPTED_LINE } from '../hooks/clock'
import { LOG_LEAD, lineBudget } from '../hooks/files'

/**
 * Terminal columns as the test counts them, apart from the module's own count:
 * `●`, `✓`, `✗` and `…` as Claude Code draws them (two wide), everything else here one.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('●✓✗…'.includes(char) ? 2 : 1), 0)

/**
 * Exit 0. The record names `returnCodeInterpretation` and `backgroundTaskId`
 * among its keys even when neither is set, so they are here, unset.
 */
const EXIT_0 = {
  ref: 1,
  result: {
    stdout: 'done',
    stderr: '',
    interrupted: false,
    isImage: false,
    noOutputExpected: false,
    returnCodeInterpretation: undefined,
    backgroundTaskId: undefined,
  },
  text: 'done',
  isReadOnly: true as const,
}

/** A non-zero exit, as core marks it: an error, the exit code first. */
const exitError = (code: number, output = '') => {
  const text = output === '' ? `Exit code ${code}` : `Exit code ${code}\n${output}`

  return { ref: 2, isError: true as const, result: `Error: ${text}`, text }
}

/** `grep` with no match exits 1, which Claude Code does not mark as an error. */
const GREP_NO_MATCH = {
  ref: 3,
  result: { stdout: '', stderr: '', interrupted: false, returnCodeInterpretation: 'No matches found' },
  text: '(Bash completed with no output)',
  isReadOnly: true as const,
}

/** `run_in_background`: the command is still running when its call returns. */
const BACKGROUND = {
  ref: 4,
  result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bdyqblyy6' },
  text: 'Command running in background with ID: bdyqblyy6. Output is being written to: /tmp/tasks/bdyqblyy6.output',
}

const INTERRUPTED = { ref: 5, result: { stdout: 'half', stderr: '', interrupted: true }, text: 'half' }

/** The person pressed No at the permission prompt. */
const USER_SAID_NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

/** A permission deny rule matched the command. */
const RULE_DENIED = 'Permission to use Bash with command cat /etc/hostname has been denied.'

/** A call core reports as an error, its text as the model read it. */
const errored = (text: string) => ({ ref: 6, isError: true as const, result: `Error: ${text}`, text })

test('the screen lines are the ones issue #134 locked', () => {
  expect(CALL_USAGE).toBe('/call green|red · exit 0 is green, else red')
  expect(callAcceptedLine('green')).toBe('call set · green · revealed when Claude stops')
  expect(callAcceptedLine('red')).toBe('call set · red · revealed when Claude stops')
  expect(CALL_CLOSED_LINE).toBe('bets closed · Claude already ran a command')
  expect(NO_BASH_LINE).toBe('no Bash this turn · no score')
  expect(INTERRUPTED_LINE).toBe('turn interrupted · no score')
  expect(callRevealLine({ said: 'green', last: 'green', hit: true })).toBe('call hit · said green · last Bash green')
  expect(callRevealLine({ said: 'green', last: 'red', hit: false })).toBe('call miss · said green · last Bash red')
  expect(callRevealLine({ said: 'red', last: 'red', hit: true })).toBe('call hit · said red · last Bash red')
  expect(callRevealLine({ said: 'red', last: 'green', hit: false })).toBe('call miss · said red · last Bash green')
})

test('/call takes green or red', () => {
  expect(parseCallBet('green')).toBe('green')
  expect(parseCallBet('red')).toBe('red')
})

test('case does not matter, and the bet is kept lowercase', () => {
  for (const typed of ['GREEN', 'Green', 'gReEn']) expect(parseCallBet(typed)).toBe('green')
  for (const typed of ['RED', 'Red', 'rEd']) expect(parseCallBet(typed)).toBe('red')
})

test('spaces around the one word are dropped', () => {
  expect(parseCallBet('  green ')).toBe('green')
  expect(parseCallBet('\tred\n')).toBe('red')
  expect(parseCallBet(' GREEN\t')).toBe('green')
})

test('nothing, two words, a longer word or any other word is no bet', () => {
  for (const typed of ['', '   ', 'greenish', 'reddish', 'green red', 'red green', 'green green', 'gree', 'g', 'r']) {
    expect(parseCallBet(typed)).toBeUndefined()
  }
  for (const typed of ['gr een', 'green!', '"green"', 'pass', 'fail', 'yes', '0', '1', 'exit 0', 'green-ish', 'red.']) {
    expect(parseCallBet(typed)).toBeUndefined()
  }
})

test('arguments that are not text are no bet', () => {
  expect(parseCallBet(undefined)).toBeUndefined()
  expect(parseCallBet(null)).toBeUndefined()
  expect(parseCallBet(0)).toBeUndefined()
  expect(parseCallBet(['green'])).toBeUndefined()
  expect(parseCallBet({ said: 'red' })).toBeUndefined()
})

test('exit 0 is green', () => {
  expect(bashDidRun(EXIT_0)).toBe(true)
  expect(bashOutcome(EXIT_0)).toBe('green')
  // With no output, and with neither key on the record at all.
  expect(bashOutcome({ result: { stdout: '', stderr: '', interrupted: false } })).toBe('green')
})

test('a non-zero exit is red: false, exit 3, a command not found', () => {
  for (const ran of [exitError(1), exitError(3), exitError(127, '/bin/bash: line 1: nosuchcmd_xyz: command not found')]) {
    expect(bashDidRun(ran)).toBe(true)
    expect(bashOutcome(ran)).toBe('red')
  }
})

test('grep with no match is red: exit 1 that Claude Code does not mark as an error', () => {
  expect(bashDidRun(GREP_NO_MATCH)).toBe(true)
  expect(bashOutcome(GREP_NO_MATCH)).toBe('red')
  // Any interpretation at all means the exit was not 0.
  expect(bashOutcome({ result: { stdout: '', stderr: '', interrupted: false, returnCodeInterpretation: 'Some differences found' } })).toBe('red')
  // An empty one says nothing, and exit 0 never sets one.
  expect(bashOutcome({ result: { stdout: '', stderr: '', interrupted: false, returnCodeInterpretation: '' } })).toBe('green')
})

test('an interrupted command is red', () => {
  expect(bashDidRun(INTERRUPTED)).toBe(true)
  expect(bashOutcome(INTERRUPTED)).toBe('red')
})

test('any other tool error is red: it ran, or tried to, and did not pass', () => {
  for (const ran of [
    errored('spawn /bin/bash ENOENT'),
    { isError: true as const, result: 'InputValidationError: command is missing' },
    { isError: true as const, result: undefined },
    { isError: true as const, result: { stdout: '', stderr: '', interrupted: false } },
  ]) {
    expect(bashDidRun(ran)).toBe(true)
    expect(bashOutcome(ran)).toBe('red')
  }
})

test('a command still running in the background ran, and its exit is not known yet', () => {
  expect(bashDidRun(BACKGROUND)).toBe(true)
  expect(bashOutcome(BACKGROUND)).toBeUndefined()
  // Moved to the background on its timeout: the same.
  expect(
    bashOutcome({ result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'b1', timedOutAfterMs: 120_000 } }),
  ).toBeUndefined()
})

test('a call a hook denied did not run, an empty reason included', () => {
  for (const ran of [{ deny: 'not in this repo' }, { deny: '' }]) {
    expect(bashDidRun(ran)).toBe(false)
    expect(bashOutcome(ran)).toBeUndefined()
  }
})

test('a call the person said no to, or a deny rule refused, did not run', () => {
  for (const ran of [errored(USER_SAID_NO), errored(RULE_DENIED)]) {
    expect(isRefusal(ran)).toBe(true)
    expect(bashDidRun(ran)).toBe(false)
    expect(bashOutcome(ran)).toBeUndefined()
  }
})

test("a call a PreToolUse hook in the user's settings blocked did not run", () => {
  // The shape captured live on 2.1.319 and 2.1.346: an error, with the hook's command and its reason.
  const blocked = {
    isError: true,
    result: 'Error: PreToolUse:Bash hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n',
    text: 'PreToolUse:Bash hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n',
  }
  expect(isRefusal(blocked)).toBe(true)
  expect(bashDidRun(blocked)).toBe(false)
  expect(bashOutcome(blocked)).toBeUndefined()
  // A command that printed those words and failed is still a failure.
  expect(bashOutcome(exitError(1, 'PreToolUse:Bash hook error'))).toBe('red')
})


test('a PreToolUse hook that denies with JSON, with or without a reason, did not run', () => {
  // Captured live on 2.1.319 and 2.1.346: a hook answering permissionDecision deny.
  // With a reason it is the hook's own text; without one, Blocked by hook.
  for (const said of ['PreToolUse:Bash hook error: no shell for you today', 'PreToolUse:Bash hook error: Blocked by hook']) {
    const blocked = { isError: true, result: `Error: ${said}`, text: said }
    expect(isRefusal(blocked)).toBe(true)
    expect(bashDidRun(blocked)).toBe(false)
    expect(bashOutcome(blocked)).toBeUndefined()
  }
})

test('the hook prefix counts only at the start of the error text', () => {
  // Dropping the ^ anchor would read a command that failed after printing those words as refused.
  expect(isRefusal(exitError(1, 'PreToolUse:Bash hook error: no shell for you today'))).toBe(false)
  expect(bashOutcome(exitError(1, 'PreToolUse:Bash hook error: no shell for you today'))).toBe('red')
  expect(isRefusal(errored('see the log: PreToolUse:Bash hook error: x'))).toBe(false)
})

test('a refusal is read off the text, or off the stored error when there is no text', () => {
  expect(isRefusal({ isError: true, text: USER_SAID_NO })).toBe(true)
  expect(isRefusal({ isError: true, result: `Error: ${USER_SAID_NO}` })).toBe(true)
  expect(isRefusal({ isError: true, result: `Error: ${RULE_DENIED}` })).toBe(true)
  // Stored without the `Error: ` in front, it reads the same.
  expect(isRefusal({ isError: true, result: RULE_DENIED })).toBe(true)
})

test('a deny rule is read whatever the command, over several lines included', () => {
  expect(isRefusal(errored('Permission to use Bash with command cat <<EOF\nhi\nEOF has been denied.'))).toBe(true)
  expect(isRefusal(errored('Permission to use Bash with command git push origin main has been denied.'))).toBe(true)
  // The same wording for any tool, or put the other way.
  expect(isRefusal(errored('Permission to use Read has been denied.'))).toBe(true)
  expect(isRefusal(errored('permission for this command was denied'))).toBe(true)
})

test('those words anywhere but the start, or on a result that is not an error, are no refusal', () => {
  // A command that printed the words passed, and one that failed after printing them failed.
  const printed = { result: { stdout: USER_SAID_NO, stderr: '', interrupted: false }, text: USER_SAID_NO }
  expect(isRefusal(printed)).toBe(false)
  expect(bashOutcome(printed)).toBe('green')
  const failed = exitError(1, RULE_DENIED)
  expect(isRefusal(failed)).toBe(false)
  expect(bashOutcome(failed)).toBe('red')
  // Permission denied by the system is a failure, not a refusal of the call.
  expect(isRefusal(errored('Permission denied'))).toBe(false)
  expect(bashOutcome(errored('/bin/sh: ./build.sh: Permission denied'))).toBe('red')
})

test('a result of a shape these rules do not know ran, and decides nothing', () => {
  for (const ran of [{}, { result: undefined }, { result: null }, { result: 'ok' }, { result: 0 }, { result: [] }, { result: {} }]) {
    expect(bashDidRun(ran)).toBe(true)
    expect(bashOutcome(ran)).toBeUndefined()
  }
})

test('a bet hits when the last command exited the color it names', () => {
  expect(scoreCallBet('green', 'green')).toEqual({ said: 'green', last: 'green', hit: true })
  expect(scoreCallBet('green', 'red')).toEqual({ said: 'green', last: 'red', hit: false })
  expect(scoreCallBet('red', 'red')).toEqual({ said: 'red', last: 'red', hit: true })
  expect(scoreCallBet('red', 'green')).toEqual({ said: 'red', last: 'green', hit: false })
})

test('every stop line fits 80 columns with its lead', () => {
  const lines = [
    callRevealLine(scoreCallBet('green', 'green'), 80),
    callRevealLine(scoreCallBet('green', 'red'), 80),
    callRevealLine(scoreCallBet('red', 'red'), 80),
    callRevealLine(scoreCallBet('red', 'green'), 80),
  ]
  expect(lines).toEqual([
    'call hit · said green · last Bash green',
    'call miss · said green · last Bash red',
    'call hit · said red · last Bash red',
    'call miss · said red · last Bash green',
  ])
  for (const line of [...lines, NO_BASH_LINE, INTERRUPTED_LINE]) expect(cols(LOG_LEAD + line) <= lineBudget(80)).toBe(true)
})

test('the stop line fits the width when none was seen: 76 columns, lead included', () => {
  const line = callRevealLine(scoreCallBet('red', 'green'))
  expect(line).toBe('call miss · said red · last Bash green')
  expect(cols(LOG_LEAD + line) <= lineBudget()).toBe(true)
})

test('in a narrow terminal the stop line is cut to the width, an ellipsis last', () => {
  // 48 columns: 44 usable, 22 of them the lead. The cut keeps one column spare.
  const line = callRevealLine(scoreCallBet('green', 'red'), 48)
  expect(line).toBe('call miss · said gr…')
  expect(cols(LOG_LEAD + line)).toBe(lineBudget(48) - 1)
  for (let columns = 30; columns < 80; columns++) {
    const cut = callRevealLine(scoreCallBet('red', 'green'), columns)
    expect(cols(LOG_LEAD + cut) <= lineBudget(columns)).toBe(true)
    expect(cut.startsWith('c')).toBe(true)
    expect(cut.includes(' …')).toBe(false)
  }
})
