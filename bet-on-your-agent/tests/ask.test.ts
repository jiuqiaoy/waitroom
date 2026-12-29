/**
 * bet-ask's own rules, without the engine: which `/ask` arguments make a bet,
 * which answers leave a dialog to show, which tool calls ran, which
 * questions were put to the person, how a bet is scored, and the line
 * printed when the turn stops.
 *
 * The results below are the shapes Claude Code 2.1.319 and 2.1.346 gave
 * live, the same on both, cut to the fields that matter.
 */

import { expect, test } from 'claude-code/testing'

import {
  ASK_CLOSED_LINE,
  ASK_USAGE,
  askAcceptedLine,
  askRevealLine,
  isAnswered,
  parseAskBet,
  QUESTION_TOOL,
  questionLedger,
  questionShown,
  scoreAskBet,
  toolDidRun,
} from '../hooks/ask'
import { INTERRUPTED_LINE } from '../hooks/clock'
import { LOG_LEAD, lineBudget } from '../hooks/files'

/**
 * Terminal columns as the test counts them, apart from the module's own count:
 * `●`, `✓`, `✗`, `…` and `×` as Claude Code draws them (two wide), everything else here one.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('●✓✗…×'.includes(char) ? 2 : 1), 0)

/** The person pressed No, or Esc, at the dialog. */
const USER_SAID_NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

/** A call core reports as an error, its text as the model read it. */
const errored = (text: string) => ({ isError: true as const, result: `Error: ${text}`, text })

/** An AskUserQuestion the person answered, as 2.1.319 and 2.1.346 return it. */
const ANSWERED = {
  ref: 1,
  result: {
    questions: [{ question: 'Which color do you prefer?', header: 'Color', options: [], multiSelect: false }],
    answers: { 'Which color do you prefer?': 'Red' },
    annotations: {},
  },
  text: 'Your questions have been answered: "Which color do you prefer?"="Red". You can now continue with these answers in mind.',
  isReadOnly: true as const,
}

test('the usage line explains need and solo, and fits 80 columns', () => {
  expect(ASK_USAGE).toBe('/ask need|solo · need: Claude asks you · solo: no')
  expect(cols(ASK_USAGE) < 80).toBe(true)
})

test('the screen lines are the ones issue #140 locked', () => {
  expect(askAcceptedLine('need')).toBe('ask set · need · revealed when Claude stops')
  expect(askAcceptedLine('solo')).toBe('ask set · solo · revealed when Claude stops')
  expect(ASK_CLOSED_LINE).toBe('bets closed · Claude already started')
  expect(INTERRUPTED_LINE).toBe('turn interrupted · no score')
  expect(askRevealLine({ said: 'need', asked: 2, hit: true })).toBe('ask hit · said need · Claude asked 2×')
  expect(askRevealLine({ said: 'solo', asked: 1, hit: false })).toBe('ask miss · said solo · Claude asked 1×')
  expect(askRevealLine({ said: 'solo', asked: 0, hit: true })).toBe("ask hit · said solo · Claude didn't ask")
  expect(askRevealLine({ said: 'need', asked: 0, hit: false })).toBe("ask miss · said need · Claude didn't ask")
})

test('/ask takes need or solo', () => {
  expect(parseAskBet('need')).toBe('need')
  expect(parseAskBet('solo')).toBe('solo')
})

test('case does not matter, and the bet is kept lowercase', () => {
  for (const typed of ['NEED', 'Need', 'nEeD']) expect(parseAskBet(typed)).toBe('need')
  for (const typed of ['SOLO', 'Solo', 'sOlO']) expect(parseAskBet(typed)).toBe('solo')
})

test('spaces around the one word are dropped', () => {
  expect(parseAskBet('  need ')).toBe('need')
  expect(parseAskBet('\tsolo\n')).toBe('solo')
  expect(parseAskBet(' NEED\t')).toBe('need')
})

test('nothing, two words, a longer word or any other word is no bet', () => {
  for (const typed of ['', '   ', 'needs', 'needy', 'solos', 'need solo', 'solo need', 'need need', 'nee', 'n', 's']) {
    expect(parseAskBet(typed)).toBeUndefined()
  }
  for (const typed of ['ne ed', 'need!', '"need"', 'yes', 'no', 'ask', 'alone', '1', 'need-it', 'solo.', 'green']) {
    expect(parseAskBet(typed)).toBeUndefined()
  }
})

test('arguments that are not text are no bet', () => {
  expect(parseAskBet(undefined)).toBeUndefined()
  expect(parseAskBet(null)).toBeUndefined()
  expect(parseAskBet(0)).toBeUndefined()
  expect(parseAskBet(['need'])).toBeUndefined()
  expect(parseAskBet({ said: 'solo' })).toBeUndefined()
})

test('a permission request that nothing beneath answered leaves the dialog to show', () => {
  // What 2.1.319 and 2.1.346 gave on every dialog: the settings hooks beneath answered nothing.
  expect(isAnswered({})).toBe(false)
  // A field that decides nothing is no answer.
  expect(isAnswered({ additionalContext: ['note'] })).toBe(false)
  expect(isAnswered({ stopReason: 'x' })).toBe(false)
  // Nothing at all is no answer either.
  expect(isAnswered(undefined)).toBe(false)
  expect(isAnswered(null)).toBe(false)
})

test('a hook beneath that allows, denies, blocks or stops answers in the person’s place: no dialog shows', () => {
  expect(isAnswered({ decision: { behavior: 'allow' } })).toBe(true)
  expect(isAnswered({ decision: { behavior: 'allow', updatedInput: { command: 'ls' } } })).toBe(true)
  expect(isAnswered({ decision: { behavior: 'deny', message: 'no' } })).toBe(true)
  expect(isAnswered({ block: 'not here' })).toBe(true)
  // An empty reason still blocks, as an empty deny still denies.
  expect(isAnswered({ block: '' })).toBe(true)
  expect(isAnswered({ preventContinuation: true, stopReason: 'stop' })).toBe(true)
})

test('a tool call that ran: an answer, an error of its own, or a result of any shape', () => {
  for (const ran of [
    { result: { stdout: 'done', stderr: '', interrupted: false }, text: 'done' },
    ANSWERED,
    errored('Exit code 1'),
    errored('File does not exist.'),
    { isError: true as const, result: 'InputValidationError: file_path is missing' },
    {},
    { result: 'ok' },
  ]) {
    expect(toolDidRun(ran)).toBe(true)
  }
})

test('a tool call a hook denied did not run, an empty reason included', () => {
  for (const ran of [{ deny: 'not in this repo' }, { deny: '' }]) expect(toolDidRun(ran)).toBe(false)
})

test('a tool call the person said no to, or a deny rule refused, did not run, whatever the tool', () => {
  for (const ran of [
    errored(USER_SAID_NO),
    errored('Permission to use Bash with command cat /etc/hostname has been denied.'),
    errored('Permission to use Read has been denied.'),
    // The test kit's own refusal when nobody can be asked.
    errored('Permission to use AskUserQuestion has been denied. IMPORTANT: You *may* attempt to accomplish this action using other tools.'),
    { isError: true as const, result: `Error: ${USER_SAID_NO}` },
  ]) {
    expect(toolDidRun(ran)).toBe(false)
  }
})

test("a tool call a PreToolUse hook in the user's settings blocked did not run, whatever the tool", () => {
  // Captured live: Bash on 2.1.319 and 2.1.346, Read on 2.1.319.
  for (const tool of ['Bash', 'Read', 'Write', 'mcp__elicit__ask_name']) {
    const said = `PreToolUse:${tool} hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n`
    expect(toolDidRun(errored(said))).toBe(false)
    expect(toolDidRun({ isError: true, result: `Error: ${said}` })).toBe(false)
  }
})

test('those words anywhere but the start, or on a result that is not an error, mean the call ran', () => {
  expect(toolDidRun(errored('Exit code 1\nPreToolUse:Read hook error: x'))).toBe(true)
  expect(toolDidRun(errored(`Exit code 1\n${USER_SAID_NO}`))).toBe(true)
  expect(toolDidRun({ result: { stdout: 'PreToolUse:Read hook error: x' }, text: 'PreToolUse:Read hook error: x' })).toBe(true)
  expect(toolDidRun({ result: { stdout: USER_SAID_NO }, text: USER_SAID_NO })).toBe(true)
  // Permission denied by the system is a failure, not a refusal of the call.
  expect(toolDidRun(errored('/bin/sh: ./build.sh: Permission denied'))).toBe(true)
})

test('the question tool is AskUserQuestion', () => {
  expect(QUESTION_TOOL).toBe('AskUserQuestion')
})

test('a question the person answered, or said no to, was shown to them', () => {
  expect(questionShown(ANSWERED)).toBe(true)
  // Answered by itself after the person was away: the dialog still waited on them.
  expect(questionShown({ result: { questions: [], answers: {}, afkTimeoutMs: 60_000 }, text: 'answered' })).toBe(true)
  expect(questionShown(errored(USER_SAID_NO))).toBe(true)
  expect(questionShown({ isError: true, result: `Error: ${USER_SAID_NO}` })).toBe(true)
})

test('a question a hook denied, a rule or a settings hook refused, or that failed before its dialog, was not shown', () => {
  for (const ran of [
    { deny: 'no questions' },
    { deny: '' },
    errored('Permission to use AskUserQuestion has been denied.'),
    errored('PreToolUse:AskUserQuestion hook error: [/tmp/blockhook.sh]: no questions\n'),
    errored('InputValidationError: questions is missing'),
    { isError: true as const, result: undefined },
  ]) {
    expect(questionShown(ran)).toBe(false)
  }
})

test('a question its permission request announced is counted by that request, not again when it comes back', () => {
  const ledger = questionLedger()
  const token = ledger.start(undefined)
  ledger.announce(undefined)
  expect(ledger.end(token)).toBe(true)
})

test('a question no permission request announced is left to its own result', () => {
  const ledger = questionLedger()
  expect(ledger.end(ledger.start(undefined))).toBe(false)
  expect(ledger.end(ledger.start('agent-1'))).toBe(false)
})

test('a permission request announces the open question of its own loop, not another', () => {
  const ledger = questionLedger()
  const mine = ledger.start(undefined)
  const theirs = ledger.start('agent-1')
  ledger.announce('agent-1')
  expect(ledger.end(mine)).toBe(false)
  expect(ledger.end(theirs)).toBe(true)
  // An agent id that is empty is the main loop, as none is.
  const main = ledger.start(undefined)
  ledger.announce('')
  expect(ledger.end(main)).toBe(true)
})

test('a permission request with no open question announces none that starts later', () => {
  const ledger = questionLedger()
  ledger.announce(undefined)
  const later = ledger.start(undefined)
  expect(ledger.end(later)).toBe(false)
})

test('one announcement is one question: the next one is still open', () => {
  const ledger = questionLedger()
  const first = ledger.start(undefined)
  const second = ledger.start(undefined)
  ledger.announce(undefined)
  expect(ledger.end(first)).toBe(true)
  expect(ledger.end(second)).toBe(false)
})

/** What a question's call and its permission request both carry: the tool's input. */
const words = (...questions: string[]) => ({
  questions: questions.map(question => ({ question, header: 'Pick', options: [], multiSelect: false })),
})

test('a permission request is for the question with its words, whichever started first', () => {
  for (const [asked, seen] of [
    ['first', [true, false]],
    ['second', [false, true]],
  ] as const) {
    const ledger = questionLedger()
    const first = ledger.start(undefined, words('Which color?', 'Which day?'))
    const second = ledger.start(undefined, words('Which color?', 'Which fruit?'))
    ledger.announce(undefined, asked === 'first' ? words('Which color?', 'Which day?') : words('Which color?', 'Which fruit?'))
    expect([ledger.end(first), ledger.end(second)]).toEqual([...seen])
  }
})

test('only the words are compared: what else the tool adds to a question changes nothing', () => {
  const ledger = questionLedger()
  const token = ledger.start(undefined, { questions: [{ question: 'Which color?' }], tool: QUESTION_TOOL })
  const other = ledger.start(undefined, { questions: [{ question: 'Which fruit?' }], tool: QUESTION_TOOL })
  ledger.announce(undefined, words('Which color?'))
  expect(ledger.end(other)).toBe(false)
  expect(ledger.end(token)).toBe(true)
})

test('of two open questions with the same words, the one that was not shown leaves the request to the other', () => {
  // Whichever comes back first.
  for (const isShownLast of [true, false]) {
    const ledger = questionLedger()
    const unseen = ledger.start(undefined, words('Which color?'))
    const shown = ledger.start(undefined, words('Which color?'))
    ledger.announce(undefined, words('Which color?'))
    if (isShownLast) ledger.end(unseen, false)
    expect(ledger.end(shown, true)).toBe(true)
    if (!isShownLast) ledger.end(unseen, false)
  }
})

test('two open questions and two requests: each question takes one, in any order, the same words included', () => {
  for (const second of ['Which fruit?', 'Which color?']) {
    for (const isFirstBackFirst of [true, false]) {
      const ledger = questionLedger()
      const tokens = [ledger.start(undefined, words('Which color?')), ledger.start(undefined, words(second))]
      ledger.announce(undefined, words(second))
      ledger.announce(undefined, words('Which color?'))
      for (const token of isFirstBackFirst ? tokens : tokens.reverse()) expect(ledger.end(token, true)).toBe(true)
    }
  }
})

test('one request is one dialog: with the same words on both questions, the second one shown is left to its own result', () => {
  const ledger = questionLedger()
  const first = ledger.start(undefined, words('Which color?'))
  const second = ledger.start(undefined, words('Which color?'))
  ledger.announce(undefined, words('Which color?'))
  expect(ledger.end(first, true)).toBe(true)
  expect(ledger.end(second, true)).toBe(false)
})

test('a request whose words no open question has, as when a hook changed them, is for any question of its loop', () => {
  const ledger = questionLedger()
  const token = ledger.start(undefined, words('Which color?'))
  ledger.announce(undefined, words('Which color, please?'))
  expect(ledger.end(token, true)).toBe(true)
  // Never for another loop's question.
  const theirs = ledger.start('agent-1', words('Which color?'))
  const mine = ledger.start(undefined, words('Which fruit?'))
  ledger.announce(undefined, words('Which color?'))
  expect(ledger.end(theirs, true)).toBe(false)
  expect(ledger.end(mine, true)).toBe(true)
})

test('a question takes the request with its own words before one with words no question has', () => {
  const ledger = questionLedger()
  const reworded = ledger.start(undefined, words('Which color?'))
  const asIs = ledger.start(undefined, words('Which fruit?'))
  ledger.announce(undefined, words('Which color, please?'))
  ledger.announce(undefined, words('Which fruit?'))
  expect(ledger.end(asIs, true)).toBe(true)
  expect(ledger.end(reworded, true)).toBe(true)
})

test('a request left over by a question that was not shown is gone with it, and counts for no later question', () => {
  const ledger = questionLedger()
  // Its words are no longer open, though another question is.
  const other = ledger.start(undefined, words('Which fruit?'))
  const unseen = ledger.start(undefined, words('Which color?'))
  ledger.announce(undefined, words('Which color?'))
  ledger.end(unseen, false)
  const again = ledger.start(undefined, words('Which color?'))
  expect(ledger.end(again, true)).toBe(false)
  expect(ledger.end(other, true)).toBe(false)
  // The same for a request with words no question had, once its loop has none open.
  const last = ledger.start(undefined, words('Which day?'))
  ledger.announce(undefined, words('Which day, please?'))
  ledger.end(last, false)
  expect(ledger.end(ledger.start(undefined, words('Which day?')), true)).toBe(false)
})

test('an input of any other shape is compared too, and never throws', () => {
  const odds = [null, [], [null], [{}], ['Which color?'], [{ question: 7 }]].map(questions => ({ questions }))
  for (const odd of [undefined, null, 'Which color?', 7, {}, [], ...odds]) {
    const ledger = questionLedger()
    const token = ledger.start(undefined, odd)
    ledger.announce(undefined, odd)
    expect(ledger.end(token, true)).toBe(true)
  }
})

test('a question that comes back twice, or was never started, is never left to be counted again', () => {
  const ledger = questionLedger()
  const token = ledger.start(undefined)
  expect(ledger.end(token)).toBe(false)
  expect(ledger.end(token)).toBe(true)
  expect(ledger.end(12345)).toBe(true)
})

test('need hits when Claude asked at least once, solo when it never did', () => {
  expect(scoreAskBet('need', 1)).toEqual({ said: 'need', asked: 1, hit: true })
  expect(scoreAskBet('need', 3)).toEqual({ said: 'need', asked: 3, hit: true })
  expect(scoreAskBet('need', 0)).toEqual({ said: 'need', asked: 0, hit: false })
  expect(scoreAskBet('solo', 0)).toEqual({ said: 'solo', asked: 0, hit: true })
  expect(scoreAskBet('solo', 1)).toEqual({ said: 'solo', asked: 1, hit: false })
  expect(scoreAskBet('solo', 2)).toEqual({ said: 'solo', asked: 2, hit: false })
})

test('every stop line fits 80 columns with its lead', () => {
  const lines = [
    askRevealLine(scoreAskBet('need', 2), 80),
    askRevealLine(scoreAskBet('solo', 1), 80),
    askRevealLine(scoreAskBet('solo', 0), 80),
    askRevealLine(scoreAskBet('need', 0), 80),
    askRevealLine(scoreAskBet('need', 12345), 80),
  ]
  expect(lines).toEqual([
    'ask hit · said need · Claude asked 2×',
    'ask miss · said solo · Claude asked 1×',
    "ask hit · said solo · Claude didn't ask",
    "ask miss · said need · Claude didn't ask",
    'ask hit · said need · Claude asked 12345×',
  ])
  for (const line of [...lines, INTERRUPTED_LINE]) expect(cols(LOG_LEAD + line) <= lineBudget(80)).toBe(true)
})

test('the stop line fits the width when none was seen: 76 columns, lead included', () => {
  const line = askRevealLine(scoreAskBet('need', 0))
  expect(line).toBe("ask miss · said need · Claude didn't ask")
  expect(cols(LOG_LEAD + line) <= lineBudget()).toBe(true)
})

test('in a narrow terminal the stop line is cut to the width, an ellipsis last', () => {
  // 48 columns: 44 usable, 22 of them the lead. The cut keeps one column spare.
  const line = askRevealLine(scoreAskBet('need', 0), 48)
  expect(line).toBe('ask miss · said nee…')
  expect(cols(LOG_LEAD + line)).toBe(lineBudget(48) - 1)
  for (let columns = 30; columns < 80; columns++) {
    for (const bet of [scoreAskBet('need', 2), scoreAskBet('solo', 0), scoreAskBet('solo', 7)]) {
      const cut = askRevealLine(bet, columns)
      expect(cols(LOG_LEAD + cut) <= lineBudget(columns)).toBe(true)
      expect(cut.startsWith('a')).toBe(true)
      expect(cut.includes(' …')).toBe(false)
    }
  }
})

test('the × after the count is two columns wide, as Claude Code draws it', () => {
  // 63 columns leave 37 after the lead: the line is 37 with × one wide, 38 with it two.
  expect(askRevealLine(scoreAskBet('need', 2), 64)).toBe('ask hit · said need · Claude asked 2×')
  const cut = askRevealLine(scoreAskBet('need', 2), 63)
  expect(cut).toBe('ask hit · said need · Claude asked…')
  expect(cols(LOG_LEAD + cut) <= lineBudget(63)).toBe(true)
})
