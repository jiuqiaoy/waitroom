/**
 * The guards in register.ts that keep a broken status line or store from
 * reaching a Bash call. Through `claude plugin test` on 2.1.319 and 2.1.346,
 * a `ui.status` or `store.get` hook that throws is skipped: wait-loop's
 * `$.ui.status` is dropped and its `$.store.get` rejects, so nothing throws
 * inside wait-loop. Here register's hooks are called directly, with a `$`
 * whose calls throw as they are made.
 *
 * Requires `claude plugin test`.
 */

import { expect, test } from 'claude-code/testing'

import { OFF_LINE } from '../hooks/loop'
import { register } from '../hooks/register'

type Hook = ($: unknown, e: unknown, next: (e: unknown) => Promise<unknown>) => Promise<unknown>

/** register's hooks by event, as it handed them to `on`. */
const hooksOf = (): ((event: string) => Hook) => {
  const hooks = new Map<string, Hook>()
  const on = (event: string, ...rest: unknown[]) => {
    hooks.set(event, rest.at(-1) as Hook)

    return { catch: () => undefined }
  }
  register(on as never, {} as never)

  return event => {
    const hook = hooks.get(event)
    if (hook === undefined) throw new Error(`register has no ${event} hook`)

    return hook
  }
}

/** A Bash command that exited 1, as core answers it. */
const FAILED = { isError: true, result: 'Error: Exit code 1', text: 'Exit code 1' }

/** A `$` with only what wait-loop calls. What `broken` names throws as it is called. */
const dollar = (broken: { status: boolean; storeGet: boolean }) => {
  const said: (string | undefined)[] = []
  const stored: Record<string, unknown> = {}
  const $ = {
    store: {
      get: (key: string): Promise<unknown> => {
        if (broken.storeGet) throw new Error('EIO: store unreadable')

        return Promise.resolve(stored[key])
      },
      set: (key: string, value: unknown): Promise<void> => {
        stored[key] = value

        return Promise.resolve()
      },
    },
    ui: {
      status: (text: string | undefined): void => {
        if (broken.status) throw new Error('no status line to draw on')
        said.push(text)
      },
    },
  }

  return { $, said, stored }
}

test('a status line that throws during a Bash call loses only the line; the result comes back as it came', async () => {
  const hook = hooksOf()
  const broken = { status: true, storeGet: false }
  const { $, said } = dollar(broken)
  for (let at = 0; at < 3; at += 1) {
    let reached = 0
    const ran = await hook('tool.call')($, { tool: 'Bash', command: 'npm test' }, async () => {
      reached += 1

      return FAILED
    })
    expect(ran).toBe(FAILED)
    expect(reached).toBe(1)
  }
  // The count was still taken: once the line can be drawn, the fourth failure reads 4.
  broken.status = false
  expect(await hook('tool.call')($, { tool: 'Bash', command: 'npm test' }, async () => FAILED)).toBe(FAILED)
  expect(said).toEqual(['npm test failed 4× this turn'])
})

test('a store that throws as it is read is a Bash call not counted; the result comes back as it came', async () => {
  const hook = hooksOf()
  const { $, said } = dollar({ status: false, storeGet: true })
  for (let at = 0; at < 4; at += 1) {
    expect(await hook('tool.call')($, { tool: 'Bash', command: 'npm test' }, async () => FAILED)).toBe(FAILED)
  }
  expect(said).toEqual([])
})

test('/wait-loop off and the next turn go on when the status line throws', async () => {
  const hook = hooksOf()
  const { $, stored } = dollar({ status: true, storeGet: false })
  expect(await hook('command.run')($, { command: 'wait-loop', args: 'off' }, async () => ({ text: 'core' }))).toEqual({
    text: OFF_LINE,
  })
  expect(stored.disabled).toBe(true)
  const begun = { turnId: 'turn-2' }
  expect(await hook('turn.start')($, { text: 'go on', turnId: 'turn-2' }, async () => begun)).toBe(begun)
})
