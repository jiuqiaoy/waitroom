/**
 * wait-loop copies bet-on-your-agent's Bash rules (hooks/call-rules.ts).
 * Every block of that copy, after its header comment, must still appear word
 * for word in bet-on-your-agent/hooks/call.ts. Outside `claude plugin test`,
 * which cannot read a file outside this plugin's folder.
 *
 * Run: node wait-loop/tests/same-rules.mjs
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const copy = readFileSync(join(here, '../hooks/call-rules.ts'), 'utf8')
const source = readFileSync(join(here, '../../bet-on-your-agent/hooks/call.ts'), 'utf8')

const body = copy.slice(copy.indexOf('*/\n') + 3)
const blocks = body.split(/\n\n+/).map(block => block.trim()).filter(block => block !== '')
const missing = blocks.filter(block => !source.includes(block))

if (blocks.length < 8) {
  console.error(`only ${blocks.length} blocks found in call-rules.ts`)
  process.exit(1)
}
for (const block of missing) console.error(`not in bet-on-your-agent/hooks/call.ts:\n${block}\n`)
console.log(`${blocks.length - missing.length} of ${blocks.length} blocks match bet-on-your-agent\t${missing.length === 0 ? 'PASS' : 'FAIL'}`)
process.exit(missing.length === 0 ? 0 : 1)
