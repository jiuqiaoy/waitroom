# wait-loop

Claude ran `npm test` three times this turn, and it failed each time. wait-loop puts that on the status line.

It reports. It never blocks, stops, or changes a command.

```sh
claude plugin marketplace add jiuqiaoy/waitroom
claude plugin install wait-loop@waitroom
```

Needs Claude Code 2.1.319 or later. Restart after installing. It is not part of the `waitroom` bundle.

## What you see

When the same Bash command fails for the third time in a row in one turn, the status line says:

```text
⚠ wait-loop: npm test failed 3× this turn
```

Claude Code draws the mark and the plugin's name. The rest is the command as Claude ran it, with each run of whitespace shown as one space and control characters such as ESC and BEL left out. Each further failure moves the count: `npm test failed 4× this turn`. A pass of that command clears the line.

The line stays up after Claude stops, so it is still there when you come back. It goes when your next turn starts, and the count starts again from nothing. Nothing from one turn carries over to the next.

A long command is cut at its end with `…` so the line fits the terminal. Only the command is cut: the count and `this turn` always show whole. Claude Code gives wait-loop the terminal's width when you type `/wait-loop`, and the line fits that width from then on. Until you type it in a session, wait-loop assumes a narrow 60 columns:

```text
⚠ wait-loop: npx jest --runIn… failed 3× this turn
```

After `/wait-loop on` in an 80-column terminal, the same command shows as `npx jest --runInBand src/features/bi… failed 3× this turn`. Any `/wait-loop` gives the width, even one that only gets the usage line. Every character outside ASCII counts as two columns, since CJK, Hangul and many emoji are drawn two wide.

## What counts

- **The same command.** Two commands are the same when they match exactly after spaces at the ends are dropped and each run of whitespace inside is one space. `npm test` and `npm  test` are the same. `npm test` and `npm tests` are not, and neither are `npm test` and `NPM test`. Only that whitespace-normalized text is compared and the working directory is ignored, so `npm test` run in two different folders counts as the same command.
- **In a row.** A pass of that command in between starts its count again. Other commands in between don't. Each command has its own count.
- **A failure.** Any exit other than 0: a tool error such as `Exit code 1`, an interrupted command, and a `grep` that matches nothing. That `grep` exits 1, which Claude Code doesn't mark as an error. These are the rules bet-on-your-agent's `/call` uses, checked live on Claude Code 2.1.319 and 2.1.346.
- **Never counted:** a subagent's commands, a command sent to the background (it has not exited yet), and a command that never ran: one you said no to, one a permission deny rule blocked, and one a hook denied, a `PreToolUse` hook in your settings included. None of these moves a count, up or back to zero.

When two commands are both at three or more, the line shows the one that failed last. When it passes, the line shows the other one.

## Commands

| Command | What it does |
| --- | --- |
| `/wait-loop off` | Clears the line and stops counting |
| `/wait-loop on` | Counts again, from nothing |

```text
wait-loop: off · /wait-loop on to turn it back on
wait-loop: on · reports repeated failing commands
```

(Claude Code puts the plugin's name in front of every reply, so the reply itself starts at the state.)

It is on when installed. Anything else after `/wait-loop` gets `/wait-loop on|off · reports repeated failing commands` and changes nothing. It runs at once, mid-turn too, and does not start a turn.

`off` is kept in this plugin's store, so it holds in new sessions until you type `/wait-loop on`. If the store can't be read, wait-loop is on.

## What it does not do

- It never denies, stops, or retries a command, and never changes what Claude sees.
- It keeps no history. The count lives in memory for one turn. The only stored value is the off switch.
- It makes no network call, sends no telemetry, does not read the transcript, and does not call a model.
- It does not take the bet's row above the prompt.

## Developing

```sh
claude plugin validate ./wait-loop
claude plugin test     ./wait-loop
node wait-loop/tests/same-rules.mjs
```

`hooks/call-rules.ts` is a word-for-word copy of the Bash result rules in `bet-on-your-agent/hooks/call.ts`. `claude plugin test` cannot read a file outside this plugin's folder, so the rules are copied, not imported, as wait-word copies wait-secret's rules. `tests/same-rules.mjs` fails when the copy and the original drift apart. Change the original first.
