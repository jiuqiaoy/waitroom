/**
 * The counting rules alone: same command, one turn's count, and the line.
 *
 * Requires `claude plugin test`.
 */

import { expect, test } from 'claude-code/testing'

import {
  EMPTY,
  LOOP_AT,
  OFF_LINE,
  ON_LINE,
  STATUS_LEAD,
  USAGE,
  loopLine,
  loopOf,
  noteRun,
  parseToggle,
  sameCommand,
  statusFor,
  type LoopCount,
} from '../hooks/loop'

/** Columns as the test counts them, apart from the module's own count: `…` and `⚠` two wide. */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('…⚠'.includes(char) ? 2 : 1), 0)

const fail = (count: LoopCount, command: string, times = 1): LoopCount => {
  let next = count
  for (let at = 0; at < times; at += 1) next = noteRun(next, command, 'red')

  return next
}

test('the line shows at the third failure in a row', () => {
  expect(LOOP_AT).toBe(3)
  expect(statusFor(fail(EMPTY, 'npm test', 1))).toBeUndefined()
  expect(statusFor(fail(EMPTY, 'npm test', 2))).toBeUndefined()
  expect(statusFor(fail(EMPTY, 'npm test', 3))).toBe('npm test failed 3× this turn')
  expect(statusFor(fail(EMPTY, 'npm test', 4))).toBe('npm test failed 4× this turn')
})

test('a pass of that command clears it, and the count starts again', () => {
  let count = fail(EMPTY, 'npm test', 2)
  count = noteRun(count, 'npm test', 'green')
  count = fail(count, 'npm test', 2)
  expect(statusFor(count)).toBeUndefined()
  count = fail(count, 'npm test', 1)
  expect(statusFor(count)).toBe('npm test failed 3× this turn')
  count = noteRun(count, 'npm test', 'green')
  expect(statusFor(count)).toBeUndefined()
  expect(count.runs).toEqual([])
})

test('a pass of a command that never failed changes nothing', () => {
  const count = fail(EMPTY, 'npm test', 2)
  expect(noteRun(count, 'ls', 'green')).toBe(count)
  expect(noteRun(EMPTY, 'ls', 'green')).toBe(EMPTY)
})

test('different commands are counted apart, and a pass of one leaves the other', () => {
  let count = EMPTY
  count = fail(count, 'npm test')
  count = fail(count, 'npm run lint')
  count = fail(count, 'npm test')
  count = fail(count, 'npm run lint')
  expect(statusFor(count)).toBeUndefined()
  count = noteRun(count, 'npm run lint', 'green')
  count = fail(count, 'npm test')
  expect(statusFor(count)).toBe('npm test failed 3× this turn')
})

test('commands that differ only in whitespace are the same command', () => {
  expect(sameCommand('  npm   test \n')).toBe('npm test')
  expect(sameCommand('npm\ttest')).toBe('npm test')
  let count = fail(EMPTY, 'npm test')
  count = fail(count, ' npm  test')
  count = fail(count, 'npm\ttest  ')
  expect(statusFor(count)).toBe('npm test failed 3× this turn')
  // Anything else is another command.
  expect(statusFor(fail(fail(fail(EMPTY, 'npm test'), 'npm test '), 'npm tests'))).toBeUndefined()
  expect(statusFor(fail(fail(fail(EMPTY, 'npm test'), 'npm test'), 'NPM test'))).toBeUndefined()
})

test('a call that did not run, ran in the background or came back in an unknown shape changes nothing', () => {
  const count = fail(EMPTY, 'npm test', 2)
  expect(noteRun(count, 'npm test', undefined)).toBe(count)
  expect(statusFor(fail(noteRun(count, 'npm test', undefined), 'npm test'))).toBe('npm test failed 3× this turn')
})

test('an empty command is not counted', () => {
  expect(fail(EMPTY, '   ', 5)).toBe(EMPTY)
})

test('the latest command to fail at three or more is the one shown; when it passes, the next one is', () => {
  let count = fail(EMPTY, 'npm test', 3)
  count = fail(count, 'make', 3)
  expect(statusFor(count)).toBe('make failed 3× this turn')
  count = fail(count, 'npm test')
  expect(statusFor(count)).toBe('npm test failed 4× this turn')
  count = noteRun(count, 'npm test', 'green')
  expect(statusFor(count)).toBe('make failed 3× this turn')
  // A newer failure under three does not hide a loop.
  count = fail(count, 'ls')
  expect(loopOf(count)).toEqual({ command: 'make', failures: 3 })
})

test('the line with its lead fits 80 columns, one to spare; only the command is cut, with …', () => {
  const long = `pnpm vitest run ${'packages/very/long/path/'.repeat(4)}spec.test.ts --reporter verbose`
  const line = loopLine(long, 3, 80)
  expect(cols(STATUS_LEAD + line)).toBeLessThanOrEqual(80 - 4 - 1)
  expect(line.endsWith('… failed 3× this turn')).toBe(true)
  expect(line.startsWith('pnpm vitest run packages/')).toBe(true)
  // The count grows; the line still fits.
  expect(cols(STATUS_LEAD + loopLine(long, 1234, 80))).toBeLessThanOrEqual(75)
  expect(loopLine(long, 1234, 80).endsWith('… failed 1234× this turn')).toBe(true)
})

test('a command that fits is not cut, up to the last column it may take', () => {
  const room = 80 - 4 - 1 - cols(STATUS_LEAD) - cols(' failed 3× this turn')
  const exact = 'x'.repeat(room)
  expect(loopLine(exact, 3, 80)).toBe(`${exact} failed 3× this turn`)
  const over = 'x'.repeat(room + 1)
  expect(loopLine(over, 3, 80)).toBe(`${'x'.repeat(room - 2)}… failed 3× this turn`)
})

test('so narrow that no command is left: … and the count stay', () => {
  expect(loopLine('npm test', 3, 30)).toBe('… failed 3× this turn')
  expect(statusFor(fail(EMPTY, 'npm test', 3))).toBe('npm test failed 3× this turn')
})

test('the words stay factual', () => {
  for (const line of [USAGE, ON_LINE, OFF_LINE, loopLine('npm test', 3)]) {
    expect(/stuck|wast|token|save/i.test(line)).toBe(false)
  }
  expect(USAGE).toBe('/wait-loop on|off · reports repeated failing commands')
})

test('/wait-loop takes on or off, in any case', () => {
  expect(parseToggle('on')).toBe('on')
  expect(parseToggle(' OFF ')).toBe('off')
  expect(parseToggle('')).toBeUndefined()
  expect(parseToggle('toggle')).toBeUndefined()
  expect(parseToggle(undefined)).toBeUndefined()
})
