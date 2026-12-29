/**
 * bet-ask: bet on whether Claude stops to ask you something this turn (#140).
 *
 * The rules alone, with no engine: which `/ask` arguments make a bet, which
 * answers leave a dialog to show, which tool calls ran, which questions the
 * person saw, how a bet is scored, and the line the turn's end prints.
 * register.tsx wires them to the command, the dialogs, the tool calls and
 * the turn's record.
 *
 * What counts as asking, as Claude Code 2.1.319 and 2.1.346 showed it live:
 * a permission request, raised as any permission dialog opens (a
 * subagent's, a question's and a plan's included), and an MCP server's
 * elicitation, raised as its form opens. Both come before the person can
 * answer, so a dialog answered at once still counts. No notification is
 * read: the one for a permission dialog comes only once it has waited 6
 * seconds.
 */

import type { AskBet, AskGuess } from '../types'
import type { BashRan } from './call'
import { isRefusal } from './call'
import { columnsOf, cutTo, DEFAULT_COLUMNS, lineBudget, LOG_LEAD } from './files'

export const ASK_USAGE = '/ask need|solo · need: Claude asks you · solo: no'

export const ASK_CLOSED_LINE = 'bets closed · Claude already started'

export const askAcceptedLine = (said: AskGuess): string => `ask set · ${said} · revealed when Claude stops`

/**
 * What an `/ask` names, or undefined for the usage line: `need` or `solo` in
 * any case, spaces around it dropped. Anything else is no bet, two words
 * included.
 */
export const parseAskBet = (args: unknown): AskGuess | undefined => {
  if (typeof args !== 'string') return undefined
  const typed = args.trim().toLowerCase()

  return typed === 'need' || typed === 'solo' ? typed : undefined
}

/** The tool whose call puts questions to the person. */
export const QUESTION_TOOL = 'AskUserQuestion'

/**
 * Whether the hooks beneath a permission request or an elicitation answered
 * it in the person's place, so no dialog shows: a decision to allow or deny,
 * a block (an empty reason included), or a stop. Anything else leaves the
 * dialog to show, `{}` above all, which is what every dialog in the live
 * checks gave.
 */
export const isAnswered = (answer: unknown): boolean => {
  if (typeof answer !== 'object' || answer === null) return false
  const { decision, block, preventContinuation } = answer as Record<string, unknown>

  return decision !== undefined || block !== undefined || preventContinuation === true
}

/**
 * A tool call's `tool.call` result, loosely: only the fields these rules
 * read, as call.ts reads a Bash call's, so a test can hand in any shape.
 */
export type ToolRan = BashRan

/** What a tool error says: its text, and a stored error with its leading `Error: ` dropped. */
const errorWords = (ran: ToolRan): string[] => {
  if (ran.isError !== true) return []
  const stored = typeof ran.result === 'string' ? ran.result.replace(/^Error: /, '') : undefined

  return [ran.text, stored].filter((said): said is string => typeof said === 'string')
}

/**
 * How Claude Code words a call that a PreToolUse hook in the user's settings
 * blocked, for any tool: `PreToolUse:Read hook error: [<command>]: <reason>`.
 * Seen live for Bash on 2.1.319 and 2.1.346, and for Read on 2.1.319.
 * call.ts reads the Bash form alone.
 */
export const HOOK_BLOCK = /^PreToolUse:\S+ hook error/

/** How the person's own No, or Esc, at a dialog comes back, for any tool: the words call.ts reads. */
const PERSON_SAID_NO = /^The user doesn['’]t want to proceed with this tool use/

/**
 * Whether a tool call ran, whatever the tool: no hook denied it, an empty
 * reason included, and neither the person, a deny rule nor a settings hook
 * refused it. An error of the tool's own, or a result of any other shape,
 * ran. Only Claude's own calls that ran keep `/ask` closed.
 */
export const toolDidRun = (ran: ToolRan): boolean =>
  ran.deny === undefined && !isRefusal(ran) && !errorWords(ran).some(said => HOOK_BLOCK.test(said))

/**
 * Whether a question's call came back from a dialog the person saw:
 * answered, an answer given by itself after they were away included, or
 * refused by them. Not one a hook denied, a deny rule or a settings hook
 * refused, or that failed before its dialog, such as a malformed question.
 */
export const questionShown = (ran: ToolRan): boolean => {
  if (ran.deny !== undefined) return false
  if (ran.isError !== true) return true

  return errorWords(ran).some(said => PERSON_SAID_NO.test(said))
}

/**
 * The questions still open, so each one's dialog counts once. Claude Code
 * 2.1.319 and 2.1.358 raise a permission request as a question's dialog
 * opens, and that request counts it. A question whose dialog raised none is
 * counted from its own result when it comes back.
 *
 * That request names no tool call on either version. With two questions open
 * in one loop, the words it puts to the person tell which one it is for.
 */
export type QuestionLedger = {
  /**
   * A question's call starts, in the loop `agentId` names (none or empty:
   * Claude's own), with the tool's `input`. Answers its token.
   */
  start: (agentId: string | undefined, input?: unknown) => number
  /** A permission request for a question came, in that loop, with the `input` its dialog shows. */
  announce: (agentId: string | undefined, input?: unknown) => void
  /**
   * That question came back, from a dialog the person saw or not. True when
   * a permission request already counted that dialog, and for a token not
   * open, so nothing is counted twice.
   */
  end: (token: number, isShown?: boolean) => boolean
}

/** The words an AskUserQuestion `input` puts to the person, as one text to compare. What else it holds is left out. */
const wordsOf = (input: unknown): string => {
  const asked = (input as { questions?: unknown } | null | undefined)?.questions

  return JSON.stringify(Array.isArray(asked) ? asked.map(one => (one as { question?: unknown } | null)?.question) : [])
}

export const questionLedger = (): QuestionLedger => {
  type Request = { loop: string; words: string; isReworded: boolean }
  type Question = { token: number; loop: string; words: string }
  let open: Question[] = []
  /** The requests no question has taken yet: each one is a dialog already counted. */
  let requests: Request[] = []
  let last = 0

  const isFor = (request: Request, question: Question): boolean =>
    request.loop === question.loop && (request.isReworded || request.words === question.words)

  return {
    start: (agentId, input) => {
      last += 1
      open.push({ token: last, loop: agentId ?? '', words: wordsOf(input) })

      return last
    },
    announce: (agentId, input) => {
      const request = { loop: agentId ?? '', words: wordsOf(input), isReworded: false }
      const inLoop = open.filter(question => question.loop === request.loop)
      if (inLoop.length === 0) return
      // Words no open question has were changed by a hook on the way to the person: any question there may be the one.
      requests.push({ ...request, isReworded: !inLoop.some(question => isFor(request, question)) })
    },
    end: (token, isShown = true) => {
      const question = open.find(one => one.token === token)
      if (question === undefined) return true
      open = open.filter(one => one !== question)
      // Only a dialog the person saw takes a request, its own words first. A
      // question refused before it showed leaves the request to the one that did.
      const mine = isShown ? requests.filter(request => isFor(request, question)) : []
      const taken = mine.find(request => !request.isReworded) ?? mine[0]
      // One that no open question can take any more must not stand in for a later question's.
      requests = requests.filter(request => request !== taken && open.some(one => isFor(request, one)))

      return taken !== undefined
    },
  }
}

/** The bet against the dialogs counted: `need` hits on one or more, `solo` on none. */
export const scoreAskBet = (said: AskGuess, asked: number): AskBet => ({
  said,
  asked,
  hit: asked > 0 === (said === 'need'),
})

/**
 * A stop line's columns. Claude Code draws `×` two wide, as it draws `●` and
 * `…`, so it counts two here and a line is never fitted one column over. A
 * cut never keeps it: it is the line's last character.
 */
const lineColumns = (line: string): number => columnsOf(line) + [...line].filter(char => char === '×').length

/**
 * The line printed when the turn stops, fitted to `lineBudget(columns)` with
 * its lead, as the `/call` reveal is. At 80 columns it fits whole. A
 * narrower terminal cuts it with an ellipsis, one column to spare.
 */
export const askRevealLine = (bet: AskBet, columns: number = DEFAULT_COLUMNS): string => {
  const told = bet.asked > 0 ? `Claude asked ${bet.asked}×` : "Claude didn't ask"
  const line = `ask ${bet.hit ? 'hit' : 'miss'} · said ${bet.said} · ${told}`
  const room = lineBudget(columns) - columnsOf(LOG_LEAD)

  return lineColumns(line) <= room ? line : cutTo(line, Math.max(1, room - 1))
}
