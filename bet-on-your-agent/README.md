# bet-on-your-agent

<img src="./.claude-plugin/icon.svg" width="56" align="right" alt="bet-on-your-agent's icon: a target, one ring with four ticks and a dot at its center">

One of the plugins in [waitroom](../README.md#plugins):
**bet-on-your-agent (your calibration)** ·
[wait-ship](../wait-ship) (what ships) · [wait-breathe](../wait-breathe) (you).

A Claude Code plugin that scores how well you call your own agent. While a turn
runs, the row above the prompt asks you how it will go. Afterwards it tells you
how calibrated you were.

```
/plugin marketplace add jiuqiaoy/waitroom
```
```
/plugin install bet-on-your-agent@waitroom
```

All three rooms at once: `/plugin install waitroom@waitroom`.

(Each as its own message; both are safe to send again. Needs Claude Code
2.1.291 or later; `claude update` if `claude --version` says otherwise.)

## Why calibration, not a wager

The most valuable skill in agentic coding is knowing how far to trust the agent
on the task in front of you, and how much context it needs to get there. Right
now that skill is learned entirely by vibes.

So this keeps no currency and no winnings. Guessing well against a house teaches
you to guess; being scored on your honesty teaches you to judge. It uses the
**Brier score** — the mean squared error of a forecast against what happened —
which is a *proper* scoring rule: you cannot improve it by shading an answer
away from what you actually believe. The payoff is not a number, it is the line
that says you run twelve points overconfident on the turns you call at 90%.

The forecast also fits the wait exactly. It takes one keypress, it is about the
thing already on your mind, and the window closes on its own when the turn
lands.

## What it does

![Claude Code just after a turn lands: above the prompt the bet row asks Did it land? you said 90% · "Fix what I flagged" with 1: Landed  2: Needed fixing  0: Skip, under wait-ship's three Draft written lines](../docs/waitroom.svg)

*A real capture (Claude Code 2.1.311), not a mockup. The ship offer was
answered a moment before, so "Did it land?" has the row.*

It lives just above the prompt, which is where you are already looking
while you wait. **Type 1 to 5 into an empty composer to answer** — no
pane to place, no focus to manage, nothing to click. (`0: Skip` is the one key
that wants the row's focus first, `ctrl+x tab` or a click: on 2.1.311 a bare
`0` stays in the composer.)

The row appears about a quarter second after you press Enter, but digits
only answer from about 0.8 seconds after Enter (measured on 2.1.319 and
2.1.325). A digit typed sooner goes into the composer (`❯ 3`) and does
not answer; delete it and press it again.

<img src="../docs/bet-forecast.svg" width="600" alt="The row above the prompt while a turn runs: a bet tag, Will &quot;In src/retry.ts, rewrite retry to take an options…&quot; land first try?, and 1: 50%  2: 65%  3: 80%  4: 90%  5: 95%  0: Skip">

The orange `bet` tag names the row, so a question that appears above the
prompt says whose it is. `0` waves the turn away and the band goes quiet for the rest of it: a prompt you
cannot dismiss is a nag.

Answer that and it asks the next thing, never both at once, so the digits
always mean the obvious thing:

```
 bet  you said 80% · how many files will it touch?
1: none  2: one  3: 2–3  4: 4+  0: Skip
```

The small counts are words on purpose: pressed by digit, `1: 0  2: 1` put "one
file" on the 2 key.

While the turn runs the row goes quiet — `bet 80% · 2–3 files · 1 written so
far` — and the count turns amber once it passes what you called. When the turn
lands, the question leads and the ask trails, so a narrow row cuts the ask and
never the question:

```
 bet  Did it land? you said 80% · "add the retry logic to the client"
1: Landed  2: Needed fixing  0: Skip
```

The row is shared with `wait-ship` and `wait-breathe`, and shows one of them
at a time. Between turns a ship offer comes first when the turn changed
files, and "Did it land?" takes the row once that is dismissed. While a turn
runs, only a breathe nudge holds the forecast back, since the window to call
the turn closes when it lands.

- **Will it land first try?** Resolved by your own verdict, which it asks for
  once the turn lands — with a `skip` if you would rather not say. Answered it
  wrong? The band holds what it recorded for one more press of `u: Undo`,
  until the next turn starts.
- **How many files?** Resolved automatically, so it needs no verdict at all.
  In a git repository it counts every file whose content the turn changed,
  however it was written — an agent that writes through a shell heredoc makes
  no `Edit` call. Outside one, it counts the `Edit`, `Write` and
  `NotebookEdit` calls the turn made. A path git cannot hash is skipped on
  its own, and that does not ask git about every other file one by one. A
  path whose hash does not come back is left as it was, not counted as
  written. When `git status` already lists more than 500 paths at the start
  of the turn — changed or untracked, not only what this turn will touch —
  there is no snapshot to diff, and the count is those same tool calls. When
  a snapshot was taken and a later `git status` lists more than 500 paths,
  the count is unknown and that question is not scored.

From your second week (see [Your first week](#your-first-week)), once those
are answered, one more optional question rotates in — how long the turn will
take, how many files (again, as a bucket of three this time), or how many tool
calls it will make — one dimension per turn, cycling through all three over
time. Same `skip`, costing nothing:

```
 bet  Bonus: how long will this turn take?
1: <30s  2: 30–90s  3: >90s  0: Skip
```

The forecast is quoted against **what you asked for**, which is the point: a
score tells you that you are overconfident, the ask tells you what about.

`/bet` opens the record:

```
You run 12 points overconfident.
Brier 0.147 over 23 scored turns — better than a coin flip.
Rank: Gold.

 said     actual   turns
  50% →     60%    5   underconfident
  80% →     64%   11   overconfident
  95% →     71%    7   overconfident

Worst calls
  95% and it did not — refactor the auth layer to use the new client
  95% and it did not — make the config loader handle overrides
  80% and it did not — rename the session helpers

File count called right 14/23.
Bonus: 15/23 correct.
The agent landed it first try 65% (15/23).
Median turn 42s.
```

Until five calls are scored it says `Calibrating ●●○○○ 2 of 5 calls` instead,
and so does the status line: two misses read as "80 points overconfident",
which is a verdict on almost nothing. Repeats of the same ask fold into one
worst-call line marked `×2`.

The headline is in words because "Brier 0.147" means nothing on its own. The
table is the part that teaches, and **Worst calls** is the part that teaches
fastest: it is always a specific kind of ask you misjudge, not forecasting in
general.

Every turn is recorded whether you bet on it or not, so even without forecasting
you accumulate the thing that is genuinely hard to intuit: how often your agent
actually lands it, how many files it actually touches, and how long it actually
takes.

## Rank

The record also carries a rank, from the Brier score over your last 20 scored
turns rather than the lifetime one, so it reflects how you are calling it
lately: `Coin-Flipper`, `Bronze`, `Silver`, `Gold`, `Platinum`, `Oracle` — or
`Unranked` under five scored turns. It sits beside the pane's own tag, and
climbing a level prints one line once: `Rank up: Silver → Gold`.

## Your first week

For someone new, the first seven days are the core loop alone: the forecast,
the file count, the verdict, the calibration and the rank. The bonus question,
the daily challenge and the badge wall stay out of the row and out of `/bet`
until then — nothing is switched off, they are simply not pushed at you while
you learn the two questions that matter. They are all in `/bet-recap` from the
first day: the badges with their progress, and the bonus and daily-challenge
rows saying when they start (`starts in 7 days`, then `starts tomorrow`).

The week is counted on this machine's own calendar, from the first session
this version meets you in — no account, nothing fetched. Anyone who already has
a record keeps everything they had, from that session on.

## Badges

Six badges sit beside the record in `/bet` and `/bet-recap` (only
`/bet-recap` in your first week), always the full set, earned or locked, so
the wall never changes shape: **First Steps** (one
scored call), **Hot Streak** (5 landed calls running), **Sharpshooter** (ten
straight scored calls under a 0.20 Brier), **Oracle Path** (reaching the top
rank once, lifetime), **Bonus Hunter** (five bonus questions right), and
**Regular** (five distinct days with a scored bet).

## Daily challenge

Once a day from your second week, one optional yes/no question rides the
same row as the bonus question — will this turn beat your own median on whichever dimension the
date picks (duration, files, or tool calls) — scored the moment the turn
lands, no verdict needed from you:

```
 bet  Daily challenge: will this turn touch more files than your median?
1: Yes  2: No  0: Skip
```

Before five calls are scored, it asks against a fixed stand-in turn instead
and says so ("...than a typical turn?"), since there is no personal median
yet to judge against. In a narrow terminal the question wraps onto a second
line rather than being cut. `/bet-recap`'s "Daily challenge" row shows a run of
right days once it reaches two (`4-day streak`), else today's own result.

## Bet on files

`/files` bets on which files Claude will change this turn. Name one to three
paths, relative to the repo root. A path doesn't have to exist yet, because
Claude may create it. The command runs mid-turn and doesn't interrupt Claude:

```
/files src/a.ts src/b.ts lib/c.ts
3 files on the line · revealed when Claude stops
```

Bets stay open until Claude's first Edit, Write or NotebookEdit of the turn.
Until then, a new `/files` replaces the old bet. After it, `/files` replies
`bets closed · Claude already started editing`. A `/files` typed between
turns is the bet for the next turn.

When the turn stops, one line marks each path:

```
files hit 2/3 · src/a.ts ✓ · src/b.ts ✓ · lib/c.ts ✗
```

A path counts as changed when Claude edited it through Edit, Write or
NotebookEdit this turn, a subagent's edits included. Shell writes don't count
yet. `./src/a.ts` and `src/a.ts` are the same path, and so are `lib/` and
`lib`. Case counts, as it does in git. If Claude changed no files in the repo,
the line is `Claude changed no files · no score`. If the line would run past the usable width (the terminal's columns minus 4, or 76 on an 80-column terminal), it lists only the misses after `files hit N/M`. With no bet,
nothing is printed.

An empty `/files`, more than three paths, an absolute path, or one outside the
repo gets `/files <path> [path] [path] · up to 3 repo paths`, and any bet
already placed stays.

The result is saved with the turn in the same bet history. The confidence
score, the file-count question and `/bet` don't change. It reads paths
locally and makes no network call.

## Bet on the clock

`/clock` bets on how long Claude will take this turn. Give one time, in
seconds, minutes, or minutes and seconds, from 5s to 60m. The command runs
mid-turn and doesn't interrupt Claude:

```
/clock 2m
clock set · 2m · revealed when Claude stops
```

Bets count only in the first 20 seconds of the turn. Until then, a new
`/clock` replaces the old bet. After that, `/clock` replies `bets closed · 20s
into the turn`. A `/clock` typed between turns is the bet for the next turn.

When the turn stops, one line scores the bet against how long the turn took,
the same measure as Claude Code's own `✻ Cogitated for …` line:

```
clock hit · said 2m · took 1m 41s
```

A hit is within 25% of the time the turn took, or within 10 seconds when that
is wider: a 2m turn is a hit for anything from 1m 30s to 2m 30s, and a 20s turn
for anything from 10s to 30s. Times are whole seconds, as in `45s`, `1m 41s`
or `12m`. If you interrupt the turn, or the turn ends on an API error or
quota limit, the line is `turn interrupted · no score` and the bet isn't
scored. With no bet, nothing is printed.

Anything else, such as `1m 30s` with a space, `2m60s`, `0m5s`, `2m0s`, `1.5m` or a bare `90`, gets
`/clock <time> · like 45s, 2m or 1m30s · 5s to 60m`, and any bet already
placed stays.

The result is saved with the turn in the same bet history. The confidence
score, the file-count question, the duration bonus question and `/bet` don't
change.

## Bet on your last command

`/call` bets on whether the last command Claude runs this turn passes. Say
`green` for a command that exits 0, or `red` for one that doesn't. Case
doesn't matter. The command runs mid-turn and doesn't interrupt Claude:

```
/call green
call set · green · revealed when Claude stops
```

Bets stay open until Claude starts its first Bash command of the turn. Until
then, a new `/call` replaces the old bet. Bets close when that command
starts, not when it ends, so you can't bet while it runs. After that, `/call`
replies `bets closed · Claude already ran a command`. A `/call` typed between
turns is the bet for the next turn.

When the turn stops, one line scores the bet against the last command to
finish:

```
call hit · said green · last Bash green
call miss · said green · last Bash red
```

Only Claude's own Bash commands count, not a subagent's. A command also has
to have run. If a plugin's hook denied it, you said no at the permission
prompt, a permission rule blocked it, or a `PreToolUse` hook in your settings
blocked it, it doesn't count and doesn't close bets. Exit 0 is green. Any
other exit is red, and so is a command that errored or was
interrupted. A `grep` that finds nothing exits 1, so it is red, even
though Claude Code doesn't show it as an error. A command sent to the background
closes bets but can't decide the bet, because it hasn't exited yet.

If no command counted this turn, the line is `no Bash this turn · no score`.
If you interrupt the turn, or the turn ends on an API error or quota limit,
the line is `turn interrupted · no score`. It is printed once, even when a
`/clock` bet is voided too. Either way the bet isn't scored and doesn't carry
over to the next turn. With no bet, nothing is printed.

Anything other than `green` or `red` gets the usage line, `/call green|red · exit 0 is green, else red`,
and any bet already placed stays.

The result is saved with the turn in the same bet history. Other bets don't
change. It reads only what Claude Code reports about each command and makes
no network call.

## Bet on whether Claude needs you

`/ask` bets on whether Claude stops to ask you something this turn. Say
`need` if you think it will, or `solo` if you think it won't. Case doesn't
matter. The command runs mid-turn and doesn't interrupt Claude:

```
/ask need
ask set · need · revealed when Claude stops
```

Bets stay open until Claude's first tool call of the turn or the first time
it asks you, whichever comes first. Until then, a new `/ask` replaces the old
bet. Bets close when that tool call starts, not when it ends. After that,
`/ask` replies `bets closed · Claude already started`. A `/ask` typed between
turns is the bet for the next turn.

When the turn stops, one line scores the bet against how many times Claude
asked:

```
ask hit · said need · Claude asked 2×
ask miss · said solo · Claude asked 1×
ask hit · said solo · Claude didn't ask
ask miss · said need · Claude didn't ask
```

Claude asked when a dialog in this session waited on you during the turn: a
permission prompt, a subagent's included, a question Claude puts to you with
AskUserQuestion, a plan to approve, or a form from an MCP server. Each dialog
counts once, even when you answer it at once, so one dialog with three
questions in it is 1×. This includes a dialog that opens as the turn begins,
before the plugin has finished setting up that turn. These don't count: a
tool call your permission rules allow without a prompt, a call a hook denies
before any prompt shows, a notification, and the idle prompt after a turn
ends. A dialog that opens between turns, such as one from a subagent still
running in the background,
counts for no turn.

A tool call also has to have run to close bets. If a plugin's hook denied
it, a permission rule blocked it, or a `PreToolUse` hook in your settings
blocked it, it doesn't close bets. If you said no at its prompt, that prompt
still counts, so bets stay closed. A subagent's tool calls close bets only
when one shows you a dialog.

If you interrupt the turn, or the turn ends on an API error or quota limit,
the line is `turn interrupted · no score`. It is printed once, even when a
`/clock` or `/call` bet is voided too. Either way the bet isn't scored and
doesn't carry over to the next turn. With no bet, nothing is printed.

Anything other than `need` or `solo` gets the usage line, `/ask need|solo · need: Claude asks you · solo: no`,
and any bet already placed stays.

The result is saved with the turn in the same bet history. Other bets don't
change. It reads only what Claude Code reports as each dialog opens and
makes no network call.

## Commands

| Command | What it does |
| --- | --- |
| `/bet` | Prints your record and opens the pane |
| `/bet-recap` | A shareable, plain-text recap card for this session, sized to fit the terminal it is printed in; in your first week, also where the badges and extras are |
| `/files <path> [path] [path]` | Bets on which files Claude changes this turn, revealed when it stops. Runs mid-turn |
| `/clock <time>` | Bets on how long Claude takes this turn, revealed when it stops. Runs mid-turn |
| `/call <green\|red>` | Bets on whether Claude's last command this turn passes, revealed when it stops. Runs mid-turn |
| `/ask <need\|solo>` | Bets on whether Claude stops to ask you something this turn, revealed when it stops. Runs mid-turn |

## Settings

| Option | Default | What it means |
| --- | --- | --- |
| `autoOpen` | `false` | Open the record pane at session start. Off by default: betting lives in the band, so the pane is only worth space when you want to read the record. |

## How the scoring works

- **Brier score** is the mean of `(forecast − outcome)²`. Lower is better.
  Saying 50% every time scores exactly `0.25`, so anything under that beats no
  skill at all, and anything over it means your confidence is actively
  misleading you.
- **The calibration table** is the part worth reading. One row per forecast you
  actually used, because a single score hides *which kind* of turn you misjudge.
- **Interrupted turns are recorded but never scored.** Stopping a turn yourself
  says nothing about the agent.
- **A bet with no verdict waits — for four hours.** It is never counted as a
  loss, so leaving one unanswered costs you nothing but the sample. Press `skip`
  and it is dropped from scoring entirely while the turn stays on the record.
  Leave it longer than four hours and it lapses the same way, so a new session
  never opens by asking about a turn you no longer remember.
- **A call that was nearly right is never held up as a worst call.** Only a miss
  wider than a coin flip makes that list.
- **"Landed" is your judgement**, which is the honest design: the thing being
  calibrated is your judgement, so it is also the ground truth.

History is kept in the plugin's own store, so it survives across sessions.
It holds the last 500 turns.

## Known limits

When you install from a local-directory marketplace (`claude plugin
marketplace add <folder>`), the hooks run from that folder, and the plugin
can't tell which store file is its own. It leaves a store file that is 0 bytes
or can't be read as it is, and every turn shows `couldn't save that turn` until
you fix or delete that file by hand. Installed from GitHub
(`jiuqiaoy/waitroom`), the plugin repairs that file itself.

`/call` knows a command was refused before it ran by the words Claude Code
uses for it: you said no at the permission prompt, a permission rule blocked
it, or a `PreToolUse` hook in your settings blocked it. Those words were
checked on Claude Code 2.1.319 and 2.1.346. A refusal worded any other way
counts as a command that failed: red.

`/ask` counts a dialog when Claude Code tells plugins it is opening: a
permission request, which also comes for a question and a plan, or an MCP
server's form. This was checked on Claude Code 2.1.319 and 2.1.346. A
permission request that a hook in your settings answers itself shows no
dialog and doesn't count. An MCP form that a hook in your settings accepts
for you may still count, because Claude Code doesn't tell plugins about that
answer. `/ask` knows a tool call was refused before it ran by the words
`/call` knows, and by `PreToolUse:<tool> hook error` for any tool. A call
refused in other words still closes bets.

## Developing

```
claude plugin validate .     # manifest and hooks, as the engine reads them
claude plugin test .         # 526 tests
```

The scoring lives in `hooks/bet.ts` with no engine dependency and is tested
directly; `hooks/register.tsx` is the hooks module and `types/index.d.ts` the
state contract. `tests/band.test.tsx` drives the whole loop through the engine:
place a bet while a turn runs, land the turn, answer the verdict, and read the
call back out of the record. bet-files' rules live in `hooks/files.ts`, tested
in `tests/files.test.ts`, and `tests/files-flow.test.ts` runs `/files` through
the engine. bet-clock's rules live in `hooks/clock.ts`, tested in
`tests/clock.test.ts`, and `tests/clock-flow.test.ts` runs `/clock` through
the engine. bet-green's rules live in `hooks/call.ts`, tested in
`tests/call.test.ts`, and `tests/call-flow.test.ts` runs `/call` through the
engine. bet-ask's rules live in `hooks/ask.ts`, tested in
`tests/ask.test.ts`, and `tests/ask-flow.test.ts` runs `/ask` through the
engine.

## The first minute

Each room shows up by itself the first time it has something to say. Every
image below is a real capture of this build: Claude Code 2.1.311 in a scratch
repository, cut from the terminal as it was, never redrawn.


bet-on-your-agent scores your calibration, not a wager. It keeps no currency
and no winnings, just whether you called it. While a turn runs, it puts a
question above the prompt:

<img src="../docs/bet-forecast.svg" width="600" alt="The row above the prompt while a turn runs: a bet tag, Will &quot;In src/retry.ts, rewrite retry to take an options…&quot; land first try?, and 1: 50%  2: 65%  3: 80%  4: 90%  5: 95%  0: Skip">

Type 1 to 5 into the empty composer and it answers: no pane, no focus, no
click. `0: Skip` is the exception. A bare `0` stays in the composer (seen live
on 2.1.311), so give the row the keys first with `ctrl+x tab`, or click it.
`/bet` shows what it has learned about you. In your first week, the forecast
and the file count are all it asks. The extras (a bonus question, a daily
challenge, a badge wall) wait in `/bet-recap` until then.
