/**
 * bet-ask through the engine: `/ask` placed between turns or before Claude's
 * first tool call or first ask, refused once either has come, scored against
 * the dialogs that waited on the person in one log line when the turn stops,
 * and kept on the turn's bet record. Tool calls, dialogs, the clock, git and
 * the store are answered by the test, each in the order and shape Claude Code
 * 2.1.319 and 2.1.346 gave live: a tool call starts, its permission request
 * (or an MCP server's elicitation) comes as the dialog opens, then the call
 * comes back. Nothing is run, fetched or sent to a model.
 *
 * Requires `claude plugin test`.
 */

import type { On } from 'claude-code'
import type { Engine } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { ASK_CLOSED_LINE, ASK_USAGE } from '../hooks/ask'
import { NO_BASH_LINE } from '../hooks/call'
import { INTERRUPTED_LINE } from '../hooks/clock'
import { LOG_LEAD, lineBudget } from '../hooks/files'
import { readBetRecord } from '../hooks/record'

const ROOT = '/repo'
const SECOND = 1000
const MINUTE = 60 * SECOND

/**
 * Terminal columns as the test counts them, apart from the module's own count:
 * `●`, `✓`, `✗`, `…` and `×` as Claude Code draws them (two wide), everything else here one.
 */
const cols = (text: string): number => [...text].reduce((sum, char) => sum + ('●✓✗…×'.includes(char) ? 2 : 1), 0)

const ran = (stdout: string, exitCode = 0) => ({
  value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
})

/** A command that exited 0, as core answers it. */
const passed = (stdout = '') => ({
  result: { stdout, stderr: '', interrupted: false },
  text: stdout === '' ? '(Bash completed with no output)' : stdout,
})

/** A call refused before it ran comes back as an error, worded as Claude Code words it. */
const refused = (text: string) => ({ isError: true, result: `Error: ${text}`, text })

const USER_SAID_NO =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed."

/**
 * A question the person answered, as 2.1.319 and 2.1.346 return it, less
 * `isReadOnly`: that one is the engine's to set, and the test kit drops it
 * from a test's answer once any plugin's hook passes the call through.
 */
const answered = (question: string) => ({
  result: { questions: [{ question, header: 'Pick', options: [], multiSelect: false }], answers: { [question]: 'A' }, annotations: {} },
  text: `Your questions have been answered: "${question}"="A". You can now continue with these answers in mind.`,
})

/** What names one call in the tables below: the tool, and its command, path or first question. */
const keyOf = (tool: string, args: Record<string, unknown>): string => {
  const questions = Array.isArray(args.questions) ? (args.questions as { question?: unknown }[]) : []
  const named = args.command ?? args.file_path ?? questions[0]?.question ?? ''

  return `${tool}:${String(named)}`
}

/**
 * How each call comes back, by its key, in the shapes live captures on Claude
 * Code 2.1.319 and 2.1.346 gave. A Bash or Read call not listed passed; a
 * question not listed was answered.
 */
const ANSWERS: Record<string, unknown> = {
  'Bash:true': passed(),
  'Bash:echo done': passed('done'),
  'Bash:false': { isError: true, result: 'Error: Exit code 1', text: 'Exit code 1' },
  // Denied by a plugin's hook beneath, with a reason and with an empty one.
  'Bash:echo DENYME': { deny: 'denied for test' },
  'Bash:echo BLANKDENY': { deny: '' },
  'Read:/repo/DENYME.txt': { deny: 'denied for test' },
  // A permission deny rule matched, and a PreToolUse hook in the user's settings blocked.
  'Bash:cat /etc/hostname': refused('Permission to use Bash with command cat /etc/hostname has been denied.'),
  'Read:/repo/denied.txt': refused('Permission to use Read has been denied.'),
  'Bash:echo BLOCKME': refused('PreToolUse:Bash hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n'),
  'Read:/repo/BLOCKME.txt': refused('PreToolUse:Read hook error: [/tmp/blockhook.sh]: blocked by settings hook for test\n'),
  // A command the person said yes to at its dialog, and one they said no to.
  'Bash:touch out.txt': passed(),
  'Bash:touch two.txt': passed(),
  'Bash:touch no.txt': refused(USER_SAID_NO),
  // An MCP tool whose server asks for a form as it runs.
  'mcp__elicit__ask_name:': { result: [{ type: 'text', text: 'elicitation answer: Ada' }], text: 'elicitation answer: Ada' },
  // Questions: answered, said no to, denied by a hook, refused by a rule or a settings hook, or malformed.
  'AskUserQuestion:Which color?': answered('Which color?'),
  'AskUserQuestion:NO?': refused(USER_SAID_NO),
  'AskUserQuestion:DENYME?': { deny: 'no questions' },
  'AskUserQuestion:RULE?': refused('Permission to use AskUserQuestion has been denied.'),
  'AskUserQuestion:BLOCK?': refused('PreToolUse:AskUserQuestion hook error: [/tmp/blockhook.sh]: no questions\n'),
  'AskUserQuestion:BROKEN?': refused('InputValidationError: questions[0].options must have 2 to 4 items'),
}

/**
 * The dialogs each call opens as it runs, by its key, before it comes back:
 * its own permission dialog, an MCP server's form, or the question itself.
 * Claude Code 2.1.319 and 2.1.346 raise a permission request for a question's
 * dialog too; `state.questionsAsk` turns that off, for a build that does not.
 */
const DIALOGS: Record<string, readonly ('permission' | 'elicitation' | 'question')[]> = {
  'Bash:touch out.txt': ['permission'],
  'Bash:touch two.txt': ['permission'],
  'Bash:touch no.txt': ['permission'],
  'mcp__elicit__ask_name:': ['permission', 'elicitation'],
  'AskUserQuestion:Which color?': ['question'],
  'AskUserQuestion:NO?': ['question'],
}

const engineBottom = ($: Engine, on: On, entries: Record<string, unknown> = {}) => {
  // Starts at 0. A turn that starts at 0 still has a start.
  const time = mock.clock(on)
  const data: Record<string, unknown> = { extrasFrom: '1900-01-01', ...entries }
  const state = {
    failReads: false,
    failWrites: false,
    /** What the settings hooks beneath a permission request answer: nothing, unless a test says. */
    permissionAnswer: {} as Record<string, unknown>,
    /** What the settings hooks beneath an elicitation answer. */
    elicitationAnswer: {} as Record<string, unknown>,
    /** Whether a question's dialog raises a permission request, as 2.1.319 and 2.1.346 do. */
    questionsAsk: true,
  }
  const logged: string[] = []
  const registered: unknown[] = []
  const writes: string[] = []
  /** Permission requests that reached the bottom: what the plugin passed down. */
  const requests: unknown[] = []
  const holds = new Map<string, { gate: Promise<void>; reach: () => void }>()
  /** Calls, by key, whose permission check asks and nobody answers: refused, as a No at the dialog is. */
  const askFor = new Set<string>()
  // No store file here: a repair must not go looking at the real store files.
  on('env.get', ($$, e) => ({ value: e.name === 'CLAUDE_CONFIG_DIR' ? '/tmp/bet-ask-flow' : undefined }))
  on('fs.exists', () => ({ value: false }))
  on('session.root', () => ({ value: ROOT }))
  on('store.get', ($$, e) => {
    if (state.failReads) throw new Error('EIO: store unreadable for a moment')

    return { value: data[e.key] }
  })
  on('store.set', ($$, e) => {
    if (state.failWrites) throw new Error('EROFS: store will not take the write')
    writes.push(e.key)
    data[e.key] = e.value

    return { value: undefined }
  })
  on('ui.log', ($$, e) => {
    logged.push(e.text)

    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('session.start', ($$, e) => ({ cwd: e.cwd }))
  on('command.register', ($$, e) => {
    registered.push(e)

    return { value: { command: e.name } }
  })
  on('turn.start', ($$, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($$, e) => ({ text: e.answer }))
  on('process.run', ($$, e) => (e.argv.join(' ').includes('--show-toplevel') ? ran(`${ROOT}\n`) : ran('')))
  on('tool.check', async ($$, e, next) =>
    askFor.has(keyOf(e.tool, (e.input ?? {}) as Record<string, unknown>)) ? { decision: 'ask' as const } : next(e),
  )
  on('classic.PermissionRequest', async ($$, e) => {
    requests.push(e)
    const held = holds.get(`PermissionRequest:${e.tool_name}`)
    if (held !== undefined) {
      holds.delete(`PermissionRequest:${e.tool_name}`)
      held.reach()
      await held.gate
    }

    return state.permissionAnswer
  })
  on('classic.Elicitation', () => state.elicitationAnswer)
  on('classic.Notification', () => ({}))
  on('classic.StopFailure', () => ({}))
  on('tool.call', async ($$, e) => {
    const args = e as unknown as Record<string, unknown>
    const tool = String(args.tool)
    const key = keyOf(tool, args)
    const held = holds.get(key)
    if (held !== undefined) {
      holds.delete(key)
      held.reach()
      await held.gate
    }
    const agent = typeof args.agentId === 'string' ? { agent_id: args.agentId } : {}
    for (const dialog of DIALOGS[key] ?? []) {
      if (dialog === 'permission') await $.classic.PermissionRequest({ tool_name: tool, tool_input: {}, ...agent })
      if (dialog === 'question' && state.questionsAsk) {
        await $.classic.PermissionRequest({ tool_name: tool, tool_input: { questions: args.questions }, ...agent })
      }
      if (dialog === 'elicitation') {
        await $.classic.Elicitation({ mcp_server_name: 'elicit', message: 'What is your name?', mode: 'form', ...agent })
      }
    }
    const fallback = tool === 'AskUserQuestion' ? answered(key.slice(tool.length + 1)) : passed()

    return (ANSWERS[key] ?? fallback) as never
  })

  /**
   * Holds the next run of the call `key` names at the tool, as a long call
   * keeps it, until `release()`. `reached` resolves once the call is there,
   * past every plugin's own start of it. `PermissionRequest:<tool>` holds the
   * next permission request for that tool at the hooks beneath, as a slow
   * settings hook keeps it, the dialog already open.
   */
  const hold = (key: string) => {
    let release = () => {}
    let reach = () => {}
    const gate = new Promise<void>(resolve => {
      release = resolve
    })
    const reached = new Promise<void>(resolve => {
      reach = resolve
    })
    holds.set(key, { gate, reach })

    return { reached, release: () => release() }
  }

  /** The bet-ask lines logged so far: the rest of the plugin's log is not under test here. */
  const askLines = () => logged.filter(line => line.startsWith('ask ') || line === INTERRUPTED_LINE)

  return { time, data, logged, registered, state, writes, requests, askFor, hold, askLines }
}

const start = ($: Engine) => $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })

const begin = ($: Engine, turnId: string, agentId?: string) =>
  $.turn.start({ text: 'fix the build', turnId, ...(agentId === undefined ? {} : { agentId }) } as never)

const finish = (
  $: Engine,
  turnId: string,
  durationMs = MINUTE,
  extra: { agentId?: string; isAborted?: boolean; reason?: 'answer' | 'aborted' | 'error' | 'refusal' } = {},
) =>
  $.turn.complete({
    turnId,
    answer: 'done',
    durationMs,
    isAborted: extra.isAborted ?? false,
    reason: extra.reason ?? (extra.isAborted === true ? 'aborted' : 'answer'),
    ...(extra.agentId === undefined ? {} : { agentId: extra.agentId }),
  } as never)

const ask = async ($: Engine, args: string): Promise<string> => {
  const result = await $.command.run({ command: 'ask', args, text: `/ask ${args}` } as never)

  return typeof result === 'object' && result !== null && 'text' in result ? String(result.text) : String(result)
}

type Loop = { agentId?: string }

/** One Bash call, Claude's own unless an `agentId` says it is a subagent's. */
const bash = ($: Engine, command: string, extra: Loop = {}) => $.tool.call({ tool: 'Bash', command, ...extra } as never)

const read = ($: Engine, file_path: string, extra: Loop = {}) => $.tool.call({ tool: 'Read', file_path, ...extra } as never)

/** One AskUserQuestion call; its first question names it in the tables above. */
const question = ($: Engine, first: string, extra: Loop & { more?: string[] } = {}) =>
  $.tool.call({
    tool: 'AskUserQuestion',
    questions: [first, ...(extra.more ?? [])].map(text => ({
      question: text,
      header: 'Pick',
      options: [
        { label: 'A', description: 'a' },
        { label: 'B', description: 'b' },
      ],
      multiSelect: false,
    })),
    ...(extra.agentId === undefined ? {} : { agentId: extra.agentId }),
  } as never)

/** A permission dialog opening, as the engine raises it, a subagent's when `agentId` is given. */
const permission = ($: Engine, tool = 'Bash', agentId?: string) =>
  $.classic.PermissionRequest({ tool_name: tool, tool_input: {}, ...(agentId === undefined ? {} : { agent_id: agentId }) })

/** An MCP server's form opening, as the engine raises it. */
const elicit = ($: Engine, mode: 'form' | 'url' = 'form', agentId?: string) =>
  $.classic.Elicitation({
    mcp_server_name: 'elicit',
    message: 'What is your name?',
    mode,
    ...(mode === 'url' ? { url: 'https://example.com/sign-in' } : {}),
    ...(agentId === undefined ? {} : { agent_id: agentId }),
  })

const notify = ($: Engine, notification_type: string) =>
  $.classic.Notification({ message: 'Claude needs your permission', notification_type })

const lastAskBet = async (data: Record<string, unknown>) => {
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })

  return record.calls.at(-1)?.ask
}

const lastTurn = (data: Record<string, unknown>) => (data.turns as Record<string, unknown>[]).at(-1)

const hasAskBet = (turn: Record<string, unknown> | undefined) => turn !== undefined && 'askBet' in turn

const SET_NEED = 'ask set · need · revealed when Claude stops'
const SET_SOLO = 'ask set · solo · revealed when Claude stops'

test('/ask is registered to run while a turn is in flight, after /call', async ($, on) => {
  const { registered } = engineBottom($, on)
  await start($)
  expect(registered).toContainEqual({
    name: 'ask',
    description: 'Bet on whether Claude needs you this turn',
    argumentHint: '<need|solo>',
    immediate: true,
  })
  expect((registered as { name: string }[]).map(one => one.name)).toEqual(['bet', 'bet-recap', 'files', 'clock', 'call', 'ask'])
})

test('no bet: nothing is printed and the record has no ask entry', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1')
  expect(askLines()).toEqual([])
  expect(hasAskBet(lastTurn(data))).toBe(false)
  expect(await lastAskBet(data)).toBeUndefined()
  expect((data.turns as unknown[]).length).toBe(1)
})

test('said need and Claude asked: a hit, saved to the record', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  expect(await ask($, 'need')).toBe(SET_NEED)
  expect(askLines()).toEqual([])
  await bash($, 'touch out.txt')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×'])
  expect(lastTurn(data)?.askBet).toEqual({ said: 'need', asked: 1, hit: true })
  expect(await lastAskBet(data)).toEqual({ said: 'need', asked: 1, hit: true })
})

test("said need and Claude didn't ask: a miss, saved as a miss", async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'true')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask miss · said need · Claude didn't ask"])
  expect(await lastAskBet(data)).toEqual({ said: 'need', asked: 0, hit: false })
})

test("said solo and Claude didn't ask: a hit", async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await bash($, 'true')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
  expect(await lastAskBet(data)).toEqual({ said: 'solo', asked: 0, hit: true })
})

test('said solo and Claude asked: a miss', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
  expect(await lastAskBet(data)).toEqual({ said: 'solo', asked: 1, hit: false })
})

test('a turn with no tool call and no dialog is scored too: Claude did not ask', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await finish($, 'turn-1')
  await begin($, 'turn-2')
  await ask($, 'need')
  await finish($, 'turn-2')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask", "ask miss · said need · Claude didn't ask"])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.askBet)).toEqual([
    { said: 'solo', asked: 0, hit: true },
    { said: 'need', asked: 0, hit: false },
  ])
})

test('every dialog counts once: two permission dialogs and a question are three, an MCP tool and its form two', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'touch out.txt')
  await bash($, 'touch two.txt')
  // A question's dialog raises its own permission request: one dialog, counted once.
  await question($, 'Which color?')
  await finish($, 'turn-1')
  // The MCP tool's own permission dialog, then the server's form: two.
  await begin($, 'turn-2')
  await ask($, 'solo')
  await $.tool.call({ tool: 'mcp__elicit__ask_name' } as never)
  await finish($, 'turn-2')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 3×', 'ask miss · said solo · Claude asked 2×'])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.askBet)).toEqual([
    { said: 'need', asked: 3, hit: true },
    { said: 'solo', asked: 2, hit: false },
  ])
})

test('a question with several questions in it is one dialog', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await question($, 'Which color?', { more: ['Which fruit?', 'Which day?'] })
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×'])
})

test('a question the person said no to still asked them', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await question($, 'NO?')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test('a question no permission request announced is counted from its own result, once', async ($, on) => {
  const { state, askLines } = engineBottom($, on)
  state.questionsAsk = false
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await question($, 'Which color?')
  await question($, 'NO?', { more: ['Which fruit?'] })
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 2×'])
})

test('a question a hook denied, a rule or a settings hook refused, or that failed first, did not ask', async ($, on) => {
  const { state, askLines } = engineBottom($, on)
  state.questionsAsk = false
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  for (const first of ['DENYME?', 'RULE?', 'BLOCK?', 'BROKEN?']) await question($, first)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test("a subagent's question counts too, from its permission request or its own result", async ($, on) => {
  const { state, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await question($, 'Which color?', { agentId: 'agent-1' })
  await finish($, 'turn-1')
  state.questionsAsk = false
  await begin($, 'turn-2')
  await ask($, 'solo')
  await question($, 'Which color?', { agentId: 'agent-1' })
  await finish($, 'turn-2')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×', 'ask miss · said solo · Claude asked 1×'])
})

test('a plan to approve is a dialog too: its permission request counts', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  // Claude Code 2.1.319 and 2.1.346 raise one for ExitPlanMode as the plan opens for approval.
  await permission($, 'ExitPlanMode')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test('an MCP form counts, in form and in URL mode', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await elicit($, 'form')
  await elicit($, 'url')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 2×'])
})

test('a permission request a hook beneath answers shows no dialog: it neither counts nor closes bets', async ($, on) => {
  const { state, askLines } = engineBottom($, on)
  await start($)
  for (const [at, answer] of [
    { decision: { behavior: 'allow' } },
    { decision: { behavior: 'deny', message: 'not here' } },
    { block: 'not here' },
    { block: '' },
  ].entries()) {
    state.permissionAnswer = answer
    await begin($, `turn-${at}`)
    await ask($, 'need')
    await permission($, 'Bash')
    expect(await ask($, 'solo')).toBe(SET_SOLO)
    await finish($, `turn-${at}`)
  }
  expect(askLines()).toEqual(Array.from({ length: 4 }, () => "ask hit · said solo · Claude didn't ask"))
})

test('an MCP form a hook beneath blocks shows no dialog: it neither counts nor closes bets', async ($, on) => {
  const { state, askLines } = engineBottom($, on)
  state.elicitationAnswer = { block: 'declined by a settings hook' }
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await elicit($, 'form')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a notification is no dialog: permission_prompt, idle_prompt and elicitation_dialog neither count nor close bets', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  for (const type of ['permission_prompt', 'idle_prompt', 'elicitation_dialog', 'auth_success']) await notify($, type)
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await finish($, 'turn-1')
  // And between turns.
  await notify($, 'idle_prompt')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('case and spaces around the word do not matter, and the bet is kept lowercase', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  expect(await ask($, '  NEED  ')).toBe(SET_NEED)
  expect(await ask($, '\tSolo\n')).toBe(SET_SOLO)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
  expect(await lastAskBet(data)).toEqual({ said: 'solo', asked: 0, hit: true })
})

test('anything but need or solo gets the usage line and keeps the bet already placed', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  for (const args of ['', '   ', 'needs', 'need solo', 'nee', 'yes', 'green', '0']) expect(await ask($, args)).toBe(ASK_USAGE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('an invalid /ask between turns gets the usage line and leaves no bet waiting', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  expect(await ask($, 'needy')).toBe(ASK_USAGE)
  await begin($, 'turn-1')
  await finish($, 'turn-1')
  expect(askLines()).toEqual([])
  expect(await lastAskBet(data)).toBeUndefined()
})

test('a bet placed between turns counts for the next turn, once, then clears', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  expect(await ask($, 'need')).toBe(SET_NEED)
  await begin($, 'turn-1')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×'])
  // Used once: the turn after has no bet.
  await begin($, 'turn-2')
  await bash($, 'touch out.txt')
  await finish($, 'turn-2')
  expect(askLines()).toHaveLength(1)
  // Between turns again, after a turn that asked: bets are open for the next one.
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await begin($, 'turn-3')
  await bash($, 'true')
  await finish($, 'turn-3')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×', "ask hit · said solo · Claude didn't ask"])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.askBet)).toEqual([
    { said: 'need', asked: 1, hit: true },
    undefined,
    { said: 'solo', asked: 0, hit: true },
  ])
})

test('a second bet between turns replaces the first', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await ask($, 'need')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await begin($, 'turn-1')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test("a between-turns bet can be replaced in the turn until Claude's first tool call", async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await ask($, 'need')
  await begin($, 'turn-1')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await read($, '/repo/src/a.ts')
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a new /ask before bets close replaces the bet', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  expect(await ask($, 'need')).toBe(SET_NEED)
  await bash($, 'touch out.txt')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×'])
  expect(await lastAskBet(data)).toEqual({ said: 'need', asked: 1, hit: true })
})

test("bets close at Claude's first tool call, whichever tool: anything typed after gets the closed line and writes nothing", async ($, on) => {
  const { data, writes, askLines } = engineBottom($, on)
  await start($)
  for (const [at, first] of [() => read($, '/repo/src/a.ts'), () => bash($, 'true'), () => question($, 'Which color?')].entries()) {
    await begin($, `turn-${at}`)
    await ask($, 'need')
    await first()
    const before = writes.length
    expect(await ask($, 'solo')).toBe(ASK_CLOSED_LINE)
    // Closed whatever is typed: an invalid /ask gets the same line.
    for (const args of ['', 'needs', 'need solo', 'SOLO']) expect(await ask($, args)).toBe(ASK_CLOSED_LINE)
    expect(writes.length).toBe(before)
    await finish($, `turn-${at}`)
  }
  // The bet placed before the call is the one scored.
  expect(askLines()).toEqual([
    "ask miss · said need · Claude didn't ask",
    "ask miss · said need · Claude didn't ask",
    'ask hit · said need · Claude asked 1×',
  ])
  expect(await lastAskBet(data)).toEqual({ said: 'need', asked: 1, hit: true })
  // And none of the refused ones waits for the next turn.
  await begin($, 'turn-9')
  await finish($, 'turn-9')
  expect(askLines()).toHaveLength(3)
})

test("a first bet after Claude's first tool call is refused and nothing is revealed", async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await read($, '/repo/src/a.ts')
  expect(await ask($, 'solo')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual([])
  expect(hasAskBet(lastTurn(data))).toBe(false)
})

test('bets close as the first tool call starts, not when it ends: a bet while it runs is refused', async ($, on) => {
  const { hold, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  const slow = hold('Read:/repo/src/a.ts')
  const running = read($, '/repo/src/a.ts')
  await slow.reached
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  slow.release()
  await running
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('bets close as the dialog opens, while the hooks beneath have not answered yet', async ($, on) => {
  const { hold, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  const slow = hold('PermissionRequest:Bash')
  const opening = permission($, 'Bash', 'agent-1')
  await slow.reached
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  slow.release()
  await opening
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test('bets close at the first ask too, before any tool call of Claude’s own', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  // A subagent's dialog, then an MCP form.
  await begin($, 'turn-1')
  await ask($, 'solo')
  await permission($, 'Bash', 'agent-1')
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  await begin($, 'turn-2')
  await ask($, 'solo')
  await elicit($, 'form')
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-2')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×', 'ask miss · said solo · Claude asked 1×'])
})

test('a bet that read bets as open just before the first tool call started is refused as it is written', async ($, on) => {
  const { askLines } = engineBottom($, on)
  // The next read of the open bet answers what stood when it was asked, and
  // only once released: an /ask that read the bet a moment before Claude's
  // first tool call started.
  let isArmed = false
  let reach = () => {}
  let release = () => {}
  const reached = new Promise<void>(resolve => {
    reach = resolve
  })
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  on('state.get', async ($$, e, next) => {
    const stood = await next(e)
    if (isArmed && e.plugin === 'bet-on-your-agent' && e.key === 'open') {
      isArmed = false
      reach()
      await gate
    }

    return stood
  })
  await start($)
  await begin($, 'turn-1')
  isArmed = true
  const placing = ask($, 'solo')
  await reached
  await read($, '/repo/src/a.ts')
  release()
  expect(await placing).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual([])
})

test('a bet that read bets as open just before the first dialog opened is refused as it is written', async ($, on) => {
  const { askLines } = engineBottom($, on)
  let isArmed = false
  let reach = () => {}
  let release = () => {}
  const reached = new Promise<void>(resolve => {
    reach = resolve
  })
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  on('state.get', async ($$, e, next) => {
    const stood = await next(e)
    if (isArmed && e.plugin === 'bet-on-your-agent' && e.key === 'open') {
      isArmed = false
      reach()
      await gate
    }

    return stood
  })
  await start($)
  await begin($, 'turn-1')
  isArmed = true
  const placing = ask($, 'need')
  await reached
  await elicit($, 'form')
  release()
  expect(await placing).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual([])
})

test("a subagent's tool calls that show no dialog neither close bets nor count", async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await begin($, 'sub-1', 'agent-1')
  await bash($, 'true', { agentId: 'agent-1' })
  await read($, '/repo/src/a.ts', { agentId: 'agent-1' })
  // Still open: a bet after the subagent's calls is taken.
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  expect(askLines()).toEqual([])
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
  expect(await lastAskBet(data)).toEqual({ said: 'solo', asked: 0, hit: true })
})

test("a subagent's permission dialog in the turn counts and closes bets", async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await begin($, 'sub-1', 'agent-1')
  await bash($, 'touch out.txt', { agentId: 'agent-1' })
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test('a tool call a hook denied neither closes bets nor counts, an empty reason included', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'echo DENYME')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await bash($, 'echo BLANKDENY')
  expect(await ask($, 'need')).toBe(SET_NEED)
  await read($, '/repo/DENYME.txt')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a tool call a deny rule or a settings hook refused, whatever the tool, neither closes bets nor counts', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  for (const refusal of [
    () => bash($, 'cat /etc/hostname'),
    () => read($, '/repo/denied.txt'),
    () => bash($, 'echo BLOCKME'),
    () => read($, '/repo/BLOCKME.txt'),
  ]) {
    await refusal()
    expect(await ask($, 'solo')).toBe(SET_SOLO)
  }
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a refused call after one that ran leaves bets closed', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await bash($, 'true')
  await bash($, 'echo DENYME')
  await read($, '/repo/BLOCKME.txt')
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a call whose dialog the person said no to asked them: bets stay closed and it counts', async ($, on) => {
  const { askFor, askLines } = engineBottom($, on)
  // The permission check asks and the dialog's No comes back as a refusal: the
  // engine's own path, with nobody in the test to say yes.
  askFor.add('Bash:rm -rf build')
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  const refusedCall = await bash($, 'rm -rf build')
  expect((refusedCall as { isError?: boolean }).isError).toBe(true)
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  // The same with the person's own words, through the tool.
  await begin($, 'turn-2')
  await ask($, 'need')
  await bash($, 'touch no.txt')
  expect(await ask($, 'solo')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-2')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×', 'ask hit · said need · Claude asked 1×'])
})

test('a call a rule allows runs without a dialog: it closes bets and asks nothing', async ($, on) => {
  const { requests, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await bash($, 'echo done')
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-1')
  expect(requests).toEqual([])
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a dialog between turns counts for no turn and leaves the bet waiting for the next one', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'solo')
  await finish($, 'turn-1')
  // A background agent's dialog, a form and a question after the turn ended.
  await permission($, 'Bash', 'agent-1')
  await elicit($, 'form', 'agent-1')
  await question($, 'Which color?', { agentId: 'agent-1' })
  expect(lastTurn(data)?.askBet).toEqual({ said: 'solo', asked: 0, hit: true })
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await begin($, 'turn-2')
  expect(await ask($, 'need')).toBe(SET_NEED)
  await finish($, 'turn-2')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask", "ask miss · said need · Claude didn't ask"])
})

test('a question still out when its turn ended does not count toward the next turn', async ($, on) => {
  const { state, hold, askLines } = engineBottom($, on)
  state.questionsAsk = false
  await start($)
  await begin($, 'turn-1')
  const slow = hold('AskUserQuestion:Which color?')
  const late = question($, 'Which color?', { agentId: 'agent-1' })
  await slow.reached
  await finish($, 'turn-1', MINUTE, { isAborted: true })
  await begin($, 'turn-2')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  // The first turn's question comes back, answered.
  slow.release()
  await late
  await finish($, 'turn-2')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('a dialog the hooks beneath answer only after its turn ended gives nothing back on the next turn', async ($, on) => {
  const { state, hold, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  const slow = hold('PermissionRequest:Bash')
  const late = permission($, 'Bash', 'agent-1')
  await slow.reached
  await finish($, 'turn-1', MINUTE, { isAborted: true })
  await begin($, 'turn-2')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await elicit($, 'form')
  // The first turn's request comes back answered by a hook beneath: this turn keeps its own dialog.
  state.permissionAnswer = { decision: { behavior: 'allow' } }
  slow.release()
  await late
  await finish($, 'turn-2')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test('a call still out when its turn ended gives nothing back on the next turn', async ($, on) => {
  const { hold, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  const slow = hold('Bash:echo DENYME')
  const late = bash($, 'echo DENYME')
  await slow.reached
  await finish($, 'turn-1', MINUTE, { isAborted: true })
  await begin($, 'turn-2')
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await read($, '/repo/src/a.ts')
  // The first turn's call comes back denied: bets on this turn stay closed.
  slow.release()
  await late
  expect(await ask($, 'need')).toBe(ASK_CLOSED_LINE)
  await finish($, 'turn-2')
  expect(askLines()).toEqual(["ask hit · said solo · Claude didn't ask"])
})

test('an interrupted turn says it scores nothing, keeps no ask entry, and the next turn starts fresh', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(askLines()).toEqual([INTERRUPTED_LINE])
  const turn = lastTurn(data)
  expect(turn?.isAborted).toBe(true)
  expect(hasAskBet(turn)).toBe(false)
  expect(await lastAskBet(data)).toBeUndefined()
  await begin($, 'turn-2')
  await bash($, 'touch out.txt')
  await finish($, 'turn-2')
  expect(askLines()).toEqual([INTERRUPTED_LINE])
})

test('a turn that ends on an API error voids the bet, at 0s and after a long run alike', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await ask($, 'need')
  await begin($, 'turn-1')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1', 0, { reason: 'error', isAborted: false })
  await ask($, 'solo')
  await begin($, 'turn-2')
  await bash($, 'true')
  await finish($, 'turn-2', 10 * MINUTE, { reason: 'error', isAborted: false })
  expect(askLines()).toEqual([INTERRUPTED_LINE, INTERRUPTED_LINE])
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.map(one => one.isAborted)).toEqual([false, false])
  expect(turns.some(one => 'askBet' in one)).toBe(false)
  expect(await lastAskBet(data)).toBeUndefined()
  // Neither bet carries over.
  await begin($, 'turn-3')
  await finish($, 'turn-3')
  expect(askLines()).toHaveLength(2)
})

test('a refusal still scores the bet, and so does a 0s answered turn', async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1', 3 * SECOND, { reason: 'refusal', isAborted: false })
  await ask($, 'solo')
  await begin($, 'turn-2')
  await finish($, 'turn-2', 0, { reason: 'answer', isAborted: false })
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×', "ask hit · said solo · Claude didn't ask"])
  expect(await lastAskBet(data)).toEqual({ said: 'solo', asked: 0, hit: true })
})

test('with /clock, /call and /ask on an interrupted turn, the interrupted line is printed once', async ($, on) => {
  const { data, logged } = engineBottom($, on)
  await start($)
  const call = (args: string) => $.command.run({ command: 'call', args, text: `/call ${args}` } as never)
  const clock = () => $.command.run({ command: 'clock', args: '2m', text: '/clock 2m' } as never)
  // All three.
  await begin($, 'turn-1')
  await clock()
  await call('green')
  await ask($, 'need')
  await bash($, 'touch out.txt')
  await finish($, 'turn-1', 2 * MINUTE, { isAborted: true })
  expect(logged.filter(line => line === INTERRUPTED_LINE)).toHaveLength(1)
  // /call and /ask, on an API-error turn.
  await begin($, 'turn-2')
  await call('red')
  await ask($, 'solo')
  await bash($, 'false')
  await finish($, 'turn-2', 0, { reason: 'error', isAborted: false })
  expect(logged.filter(line => line === INTERRUPTED_LINE)).toHaveLength(2)
  // /clock and /ask.
  await begin($, 'turn-3')
  await clock()
  await ask($, 'solo')
  await finish($, 'turn-3', MINUTE, { isAborted: true })
  expect(logged.filter(line => line === INTERRUPTED_LINE)).toHaveLength(3)
  // /ask alone.
  await begin($, 'turn-4')
  await ask($, 'need')
  await finish($, 'turn-4', MINUTE, { isAborted: true })
  expect(logged.filter(line => line === INTERRUPTED_LINE)).toHaveLength(4)
  const turns = data.turns as Record<string, unknown>[]
  expect(turns.some(one => 'askBet' in one || 'greenBet' in one || 'clockBet' in one)).toBe(false)
})

test('/files, /clock, /call and /ask in one turn: each reveals its own line and all four are saved', async ($, on) => {
  const { data, logged, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await $.command.run({ command: 'files', args: 'src/a.ts', text: '/files src/a.ts' } as never)
  await $.command.run({ command: 'clock', args: '2m', text: '/clock 2m' } as never)
  await $.command.run({ command: 'call', args: 'green', text: '/call green' } as never)
  await ask($, 'need')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' } as never)
  await bash($, 'touch out.txt')
  await finish($, 'turn-1', 101 * SECOND)
  expect(logged).toContain('files hit 1/1 · src/a.ts ✓')
  expect(logged).toContain('clock hit · said 2m · took 1m 41s')
  expect(logged).toContain('call hit · said green · last Bash green')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×'])
  const record = await readBetRecord({ store: { get: async (key: string) => data[key] } })
  expect(record.calls.at(-1)?.files).toEqual({ said: ['src/a.ts'], hit: ['src/a.ts'] })
  expect(record.calls.at(-1)?.clock).toEqual({ saidMs: 2 * MINUTE, tookMs: 101 * SECOND, hit: true })
  expect(record.calls.at(-1)?.green).toEqual({ said: 'green', last: 'green', hit: true })
  expect(record.calls.at(-1)?.ask).toEqual({ said: 'need', asked: 1, hit: true })
})

test('/ask and /call each close on their own: a Read closes /ask and leaves /call open', async ($, on) => {
  const { logged, askLines } = engineBottom($, on)
  await start($)
  const call = async (args: string) => {
    const result = await $.command.run({ command: 'call', args, text: `/call ${args}` } as never)

    return (result as { text?: string }).text
  }
  await begin($, 'turn-1')
  await read($, '/repo/src/a.ts')
  expect(await ask($, 'solo')).toBe(ASK_CLOSED_LINE)
  expect(await call('green')).toBe('call set · green · revealed when Claude stops')
  await bash($, 'true')
  await finish($, 'turn-1')
  expect(logged).toContain('call hit · said green · last Bash green')
  expect(askLines()).toEqual([])
  // A dialog closes /ask, not /call: no command has run yet.
  await begin($, 'turn-2')
  await ask($, 'solo')
  await permission($, 'Bash', 'agent-1')
  expect(await call('red')).toBe('call set · red · revealed when Claude stops')
  await finish($, 'turn-2')
  expect(logged).toContain(NO_BASH_LINE)
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test("a subagent's turn neither takes up a bet placed between turns nor ends one", async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  await ask($, 'need')
  await begin($, 'sub-1', 'agent-1')
  await finish($, 'sub-1', 10 * SECOND, { agentId: 'agent-1' })
  expect(askLines()).toEqual([])
  await begin($, 'turn-1')
  // The subagent's turn ended, and the main turn's bet is still open and still its own.
  await begin($, 'sub-2', 'agent-2')
  await finish($, 'sub-2', 10 * SECOND, { agentId: 'agent-2' })
  expect(askLines()).toEqual([])
  expect(await ask($, 'solo')).toBe(SET_SOLO)
  await bash($, 'touch out.txt')
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask miss · said solo · Claude asked 1×'])
})

test("a turn end that is not the bet's turn reveals nothing and keeps nothing", async ($, on) => {
  const { data, askLines } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'touch out.txt')
  await finish($, 'turn-other')
  expect(askLines()).toEqual([])
  expect(await lastAskBet(data)).toBeUndefined()
})

test('every stop line fits 80 columns with its lead', async ($, on) => {
  const { askLines } = engineBottom($, on)
  await start($)
  const turns: [string, string, { isAborted?: boolean }][] = [
    ['need', 'touch out.txt', {}],
    ['solo', 'touch out.txt', {}],
    ['solo', 'true', {}],
    ['need', 'true', {}],
    ['need', 'touch out.txt', { isAborted: true }],
  ]
  for (const [at, [said, command, extra]] of turns.entries()) {
    await begin($, `turn-${at}`)
    await ask($, said)
    await bash($, command)
    await finish($, `turn-${at}`, MINUTE, extra)
  }
  expect(askLines()).toEqual([
    'ask hit · said need · Claude asked 1×',
    'ask miss · said solo · Claude asked 1×',
    "ask hit · said solo · Claude didn't ask",
    "ask miss · said need · Claude didn't ask",
    INTERRUPTED_LINE,
  ])
  for (const line of askLines()) expect(cols(LOG_LEAD + line) <= lineBudget(80)).toBe(true)
})

test('a store that will not take the write still reveals the bet and ends the turn', async ($, on) => {
  const { state, askLines, logged } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await bash($, 'touch out.txt')
  state.failWrites = true
  await finish($, 'turn-1')
  expect(askLines()).toEqual(['ask hit · said need · Claude asked 1×'])
  expect(logged).toContain("couldn't save that turn")
  // The turn is over: an /ask now waits for the next turn instead of meeting closed bets.
  expect(await ask($, 'solo')).toBe(SET_SOLO)
})

test("each call's result comes back as the tool gave it, bet or no bet", async ($, on) => {
  const { state } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  for (const [key, answer] of Object.entries(ANSWERS)) {
    const [tool = '', named = ''] = key.split(/:(.*)/s)
    const back =
      tool === 'Bash'
        ? await bash($, named)
        : tool === 'Read'
          ? await read($, named)
          : tool === 'AskUserQuestion'
            ? await question($, named)
            : await $.tool.call({ tool } as never)
    expect(back).toEqual(answer as never)
  }
  state.questionsAsk = false
  expect(await question($, 'Which color?', { agentId: 'agent-1' })).toEqual(ANSWERS['AskUserQuestion:Which color?'] as never)
})

test('a dialog’s answer comes back as the hooks beneath gave it, and its request goes down as it came', async ($, on) => {
  const { state, requests } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  for (const answer of [
    {},
    { decision: { behavior: 'allow' as const, updatedInput: { command: 'ls' } } },
    { decision: { behavior: 'deny' as const, message: 'not here' } },
    { block: 'not here' },
  ]) {
    state.permissionAnswer = answer
    expect(await permission($, 'Bash', 'agent-1')).toEqual(answer)
  }
  const request = requests.at(-1) as Record<string, unknown>
  expect(request.tool_name).toBe('Bash')
  expect(request.tool_input).toEqual({})
  expect(request.agent_id).toBe('agent-1')
  for (const answer of [{}, { block: 'declined' }]) {
    state.elicitationAnswer = answer
    expect(await elicit($, 'form')).toEqual(answer)
  }
})

test('an /ask bet leaves the confidence bet, the file count, the tool-call count, the duration bonus and the challenge as they were', async ($, on) => {
  const { data } = engineBottom($, on)
  await start($)
  await begin($, 'turn-1')
  await ask($, 'need')
  await $.tool.call({ tool: 'Edit', file_path: `${ROOT}/src/a.ts`, old_string: 'x', new_string: 'y' } as never)
  await bash($, 'touch out.txt')
  await question($, 'Which color?')
  await bash($, 'echo DENYME')
  await permission($, 'Bash', 'agent-1')
  await finish($, 'turn-1', 101 * SECOND)
  const turn = lastTurn(data)
  expect(turn?.durationMs).toBe(101 * SECOND)
  expect(turn?.files).toBe(1)
  expect(turn?.filesBucket).toBe('1')
  // Every call Claude made counts toward the tool-call bonus, the denied one included; a dialog is no call.
  expect(turn?.toolCalls).toBe(4)
  expect(turn?.saidConfidence).toBeUndefined()
  // The first turn's bonus question is the duration one, scored off the same duration.
  expect(turn?.bonusDim).toBe('duration')
  expect(turn?.bonusActual).toBe('>90s')
  expect(turn?.saidBonus).toBeUndefined()
  expect(turn?.askBet).toEqual({ said: 'need', asked: 3, hit: true })
  const challenges = data.dailyChallenges as Record<string, unknown>[]
  expect(challenges).toHaveLength(1)
  expect(challenges[0]?.isNotTaken).toBe(true)
})
