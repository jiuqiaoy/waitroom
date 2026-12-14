/**
 * wait-loop's copy of bet-on-your-agent's Bash rules (hooks/call-rules.ts),
 * on the results its flow tests can't hand in through the engine.
 * bet-on-your-agent's tests hold the original. These hold the copy, since
 * `claude plugin test ./wait-loop` runs only this plugin's tests.
 *
 * Requires `claude plugin test`.
 */

import { expect, test } from 'claude-code/testing'

import { bashDidRun, bashOutcome, isRefusal } from '../hooks/call-rules'

const USER_SAID_NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

test('an interrupted command is red; one that ran to exit 0 is green', () => {
  expect(bashOutcome({ result: { stdout: 'half', stderr: '', interrupted: true }, text: 'half' })).toBe('red')
  expect(bashOutcome({ result: { stdout: '', stderr: '', interrupted: false } })).toBe('green')
})

test('interrupted that is not true or false is a shape these rules do not know', () => {
  for (const interrupted of ['true', 'false', 'yes', 1, 0, null, undefined, {}]) {
    expect(bashOutcome({ result: { stdout: '', stderr: '', interrupted } })).toBeUndefined()
  }
  // Not even with an explanation of the exit beside it.
  expect(
    bashOutcome({ result: { stdout: '', stderr: '', interrupted: 'yes', returnCodeInterpretation: 'No matches found' } }),
  ).toBeUndefined()
})

test('a result that is a list, or not an object at all, ran but decides nothing', () => {
  // Each odd one carries the fields of a green record, so only its kind can make it unknown.
  const fields = { stdout: '', stderr: '', interrupted: false }
  for (const result of [[], Object.assign([], fields), Object.assign(() => undefined, fields), null, undefined, 0, 5, 'ok', true]) {
    expect(bashDidRun({ result })).toBe(true)
    expect(bashOutcome({ result })).toBeUndefined()
  }
})

test('a refusal is known from its Error: result alone, when there is no text', () => {
  for (const said of [
    USER_SAID_NO,
    'Permission to use Bash with command cat /etc/hostname has been denied.',
    'PreToolUse:Bash hook error: Blocked by hook',
  ]) {
    const ran = { isError: true, result: `Error: ${said}` }
    expect(isRefusal(ran)).toBe(true)
    expect(bashDidRun(ran)).toBe(false)
    expect(bashOutcome(ran)).toBeUndefined()
  }
  // Any other error is a command that ran and failed.
  expect(isRefusal({ isError: true, result: 'Error: Exit code 1' })).toBe(false)
  expect(bashOutcome({ isError: true, result: 'Error: Exit code 1' })).toBe('red')
})
