/**
 * The counting rules alone: same command, one turn's count, and the line.
 *
 * Requires `claude plugin test`.
 */

import { expect, test } from 'claude-code/testing'

import {
  DEFAULT_COLUMNS,
  EMPTY,
  LOOP_AT,
  OFF_LINE,
  ON_LINE,
  STATUS_LEAD,
  USAGE,
  columnsOf,
  lineBudget,
  loopLine,
  loopOf,
  noteRun,
  parseToggle,
  sameCommand,
  shownCommand,
  statusFor,
  type LoopCount,
} from '../hooks/loop'

/**
 * Columns as the test counts them, apart from the module's own count: the
 * worst case, where every character outside ASCII is drawn two wide.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + (/^[\x00-\x7f]$/.test(char) ? 1 : 2), 0)

/** Any control character, Unicode category Cc. */
const CONTROL = /\p{Cc}/u

const fail = (count: LoopCount, command: string, times = 1): LoopCount => {
  let next = count
  for (let at = 0; at < times; at += 1) next = noteRun(next, command, 'red')

  return next
}

const LONG = `npx jest --runInBand ${'src/features/billing/'.repeat(4)}invoice.test.ts`

/** Commands of characters that may be drawn two wide: CJK, BMP emoji, Hangul jamo (U+1100 to U+115F), Hangul. */
const CJK = `echo ${'测试'.repeat(20)}`
const EMOJI = `echo ${'⚡✅❌⭐⌚☔'.repeat(10)}`
const JAMO = `echo ${'ᄀᄂᄃᄅ'.repeat(10)}`
const HANGUL = `echo ${'한국어'.repeat(10)}`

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

test('control characters never reach the line; tabs and line breaks show as one space', () => {
  expect(shownCommand('npm\ttest\r\n')).toBe('npm test')
  expect(shownCommand('\x1b[31mnpm test\x1b[0m')).toBe('[31mnpm test[0m')
  expect(shownCommand('npm test\x07')).toBe('npm test')
  // NUL, DEL, the C1 CSI and NEL: dropped, and the spaces around them made one.
  expect(shownCommand('make \x00\x7f\x9b2J\x85 build')).toBe('make 2J build')
  expect(shownCommand('make \x1b build')).toBe('make build')
  expect(statusFor(fail(EMPTY, 'make\x1b]0;title\x07 build\r\n', 3))).toBe('make]0;title build failed 3× this turn')
  // Every one of them, between two words.
  for (let code = 0; code <= 0x9f; code += 1) {
    if (code > 0x1f && code < 0x7f) continue
    const char = String.fromCodePoint(code)
    const line = loopLine(`npm${char}test`, 3, 80)
    expect(CONTROL.test(line), `U+${code.toString(16)}`).toBe(false)
    expect(line).toBe(/\s/.test(char) ? 'npm test failed 3× this turn' : 'npmtest failed 3× this turn')
  }
})

test('nothing else in the command is changed or masked', () => {
  const command = 'curl -H "Authorization: Bearer sk-live-1234" https://example.test/é?q=测试'
  expect(shownCommand(command)).toBe(command)
  expect(loopLine(command, 3, 200)).toBe(`${command} failed 3× this turn`)
})

test('which commands are the same is unchanged: a control character still makes another command', () => {
  expect(sameCommand('npm\x07 test')).toBe('npm\x07 test')
  expect(statusFor(fail(fail(EMPTY, 'npm test', 2), 'npm test\x07'))).toBeUndefined()
  // Three of the one with the bell are a loop, shown without it.
  expect(statusFor(fail(EMPTY, 'npm test\x07', 3))).toBe('npm test failed 3× this turn')
})

test('a command with nothing to show but control characters still counts, and the line keeps the count', () => {
  expect(shownCommand('\x1b\x07')).toBe('')
  expect(statusFor(fail(EMPTY, '\x1b\x07', 3))).toBe('failed 3× this turn')
})

test('every character outside ASCII counts two columns, a safe over-count', () => {
  expect(columnsOf('npm test')).toBe(8)
  for (const wide of ['测', '한', 'ᄀ', 'ᅟ', '⚡', '✅', '❌', '⭐', '⌚', '☔', '🚀', '⚠', '…', '×', 'é']) {
    expect(columnsOf(wide), wide).toBe(2)
  }
  expect(columnsOf(STATUS_LEAD)).toBe(16)
  expect(columnsOf(' failed 3× this turn')).toBe(21)
  expect(columnsOf(CJK)).toBe(5 + 80)
})

test('a long command is cut to fit 80 columns with its lead, one to spare; only the command is cut, with …', () => {
  const long = `pnpm vitest run ${'packages/very/long/path/'.repeat(4)}spec.test.ts --reporter verbose`
  const line = loopLine(long, 3, 80)
  expect(line).toBe('pnpm vitest run packages/very/long/p… failed 3× this turn')
  expect(cols(STATUS_LEAD + line)).toBe(80 - 4 - 1)
  // The count grows; the line still fits, and only the command gave way.
  expect(loopLine(long, 1234, 80)).toBe('pnpm vitest run packages/very/lon… failed 1234× this turn')
  expect(cols(STATUS_LEAD + loopLine(long, 1234, 80))).toBeLessThanOrEqual(75)
})

test('CJK, emoji and Hangul count two columns each, so a line of them fits 80 columns', () => {
  // 38 columns for the command at 80: `echo ` takes 5, 15 wide characters 30, and `…` 2.
  const cases: [string, string][] = [
    [CJK, `echo ${'测试'.repeat(8).slice(0, 15)}`],
    [EMOJI, `echo ${[...'⚡✅❌⭐⌚☔'.repeat(3)].slice(0, 15).join('')}`],
    [JAMO, `echo ${'ᄀᄂᄃᄅ'.repeat(4).slice(0, 15)}`],
    [HANGUL, `echo ${'한국어'.repeat(5)}`],
  ]
  for (const [command, kept] of cases) {
    const line = loopLine(command, 3, 80)
    expect(line).toBe(`${kept}… failed 3× this turn`)
    expect(cols(STATUS_LEAD + line)).toBeLessThanOrEqual(80 - 4 - 1)
  }
  expect(loopLine(CJK, 3, 80)).toBe('echo 测试测试测试测试测试测试测试测… failed 3× this turn')
  expect(loopLine(EMOJI, 3, 80)).toBe('echo ⚡✅❌⭐⌚☔⚡✅❌⭐⌚☔⚡✅❌… failed 3× this turn')
})

test('a command that fits is not cut, up to the last column it may take', () => {
  for (const columns of [80, DEFAULT_COLUMNS]) {
    const room = columns - 4 - 1 - cols(STATUS_LEAD) - cols(' failed 3× this turn')
    const exact = 'x'.repeat(room)
    expect(loopLine(exact, 3, columns)).toBe(`${exact} failed 3× this turn`)
    expect(cols(STATUS_LEAD + loopLine(exact, 3, columns))).toBe(columns - 4 - 1)
    const over = 'x'.repeat(room + 1)
    expect(loopLine(over, 3, columns)).toBe(`${'x'.repeat(room - 2)}… failed 3× this turn`)
  }
})

test('a cut that ends on a space leaves no space before …', () => {
  // At 80 columns the command has 38: 36 kept and 2 for `…`. The 36th is a space.
  expect(loopLine(`${'a'.repeat(35)} ${'b'.repeat(10)}`, 3, 80)).toBe(`${'a'.repeat(35)}… failed 3× this turn`)
})

test('until the width is known, the line fits 60 columns, the count whole', () => {
  expect(DEFAULT_COLUMNS).toBe(60)
  expect(lineBudget()).toBe(56)
  let count = fail(EMPTY, LONG, 3)
  expect(statusFor(count)).toBe('npx jest --runIn… failed 3× this turn')
  expect(cols(STATUS_LEAD + (statusFor(count) ?? ''))).toBe(60 - 4 - 1)
  count = fail(count, LONG, 9)
  expect(statusFor(count)).toBe('npx jest --runI… failed 12× this turn')
  expect(statusFor(fail(EMPTY, CJK, 3))).toBe('echo 测试测试测… failed 3× this turn')
  expect(statusFor(fail(EMPTY, EMOJI, 3))).toBe('echo ⚡✅❌⭐⌚… failed 3× this turn')
  for (const command of [LONG, CJK, EMOJI, JAMO, HANGUL]) {
    expect(cols(STATUS_LEAD + (statusFor(fail(EMPTY, command, 3)) ?? ''))).toBeLessThanOrEqual(60 - 4 - 1)
  }
})

test('at any width the count and this turn stay whole, and the line fits wherever it can', () => {
  const commands = [LONG, CJK, EMOJI, JAMO, HANGUL, `${'a'.repeat(35)} \x1b[2J${'b'.repeat(40)}`, 'npm test']
  for (let columns = 20; columns <= 200; columns += 1) {
    for (const failures of [3, 10, 100, 1234]) {
      const tail = ` failed ${failures}× this turn`
      for (const command of commands) {
        const line = loopLine(command, failures, columns)
        expect(line.endsWith(tail)).toBe(true)
        expect(CONTROL.test(line)).toBe(false)
        if (cols(`${STATUS_LEAD}…${tail}`) <= lineBudget(columns) - 1) {
          expect(cols(STATUS_LEAD + line), `${columns} columns`).toBeLessThanOrEqual(lineBudget(columns) - 1)
        }
        // Only the command gives way: what is left of it starts the line, cut with … or whole.
        const kept = line.slice(0, -tail.length)
        const shown = shownCommand(command)
        expect(kept === shown || (kept.endsWith('…') && shown.startsWith(kept.slice(0, -1)))).toBe(true)
      }
    }
  }
})

test('so narrow that no command is left: … and the count stay', () => {
  expect(loopLine('npm test', 3, 30)).toBe('… failed 3× this turn')
  expect(statusFor(fail(EMPTY, 'npm test', 3))).toBe('npm test failed 3× this turn')
})

test('the /wait-loop replies leave out the name Claude Code already shows in front of them', () => {
  expect(ON_LINE).toBe('on · reports repeated failing commands')
  expect(OFF_LINE).toBe('off · /wait-loop on to turn it back on')
  for (const line of [ON_LINE, OFF_LINE]) expect(line.startsWith('wait-loop')).toBe(false)
  expect(USAGE).toBe('/wait-loop on|off · reports repeated failing commands')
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
