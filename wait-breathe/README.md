# wait-breathe

<img src="./.claude-plugin/icon.svg" width="56" align="right" alt="wait-breathe's icon: three breathing rings">

One of the plugins in [waitroom](../README.md#plugins):
[bet-on-your-agent](../bet-on-your-agent) (your calibration) ·
[wait-ship](../wait-ship) (what ships) · **wait-breathe (you)**.

A Claude Code plugin that asks you, once in a while, to take care of yourself
during a long turn. Off by default.

```
/plugin marketplace add jiuqiaoy/waitroom
```
```
/plugin install wait-breathe@waitroom
```

All three rooms at once: `/plugin install waitroom@waitroom`.

(Each as its own message; both are safe to send again. Needs Claude Code
2.1.291 or later; `claude update` if `claude --version` says otherwise.)

## Why this is off by default

Every other mod in this marketplace earns its place by giving the wait
something to do. This one does the opposite on purpose: the only thing it asks
is that you, not the agent, get a turn once a session runs long. That is a
different kind of claim on your attention, and not everyone wants a plugin
making it — so it stays silent until you turn it on.

**To turn it on:** send `/breathe`. The next `/breathe` turns it off again.
It is the same switch as *Enable the breathing nudges* on this mod's install
screen and under `/plugin` → `wait-breathe`, so flipping it either way moves
both.

## What it does

Turned on, nothing changes about a normal turn. Only once a single turn runs
past `longTurnSeconds` (90 by default) does one line show up in the row above
the prompt — the same row `bet-on-your-agent` and `wait-ship` use:

<img src="../docs/breathe-nudge.svg" width="600" alt="The row above the prompt: a grey breathe tag, posture check: reset how you are sitting, and b: Took it">

*A real capture (Claude Code 2.1.311), not a mockup. The tag stays grey on
purpose: of the rooms' tags, this one is the quietest.*

That's the whole interaction. No health claim, no "you should," just the
action: posture check, a 20-20-20 eye break, 4-4-4 breathing, or stand up and
stretch — rotating in that order, so it is never the same one twice running.
If you want it counted, give the row the keys (`ctrl+x tab`, or a click) and
press `b`; a letter typed into the prompt stays in the prompt. If not, carry
on: it clears itself once the turn ends either way.

- **At most one line per turn.** However long the turn keeps running past the
  threshold, it already said its one thing.
- **At most one line every ten minutes**, regardless of how many turns run
  long in between.
- **Zero required keys.** Nothing here ever needs an answer — not even the
  `Took it` button, which only exists to let the count mean something.
- **It comes first in the shared row.** The row shows one waitroom mod at a
  time, so while the nudge is up a `bet-on-your-agent` question waits behind
  it rather than stacking a second row of buttons on top, and has the row back
  the moment you press `b` or the turn ends. Only a survey of Claude Code's own
  holds the nudge back. On Claude Code 2.1.323 and later, a row from a plugin
  outside the waitroom suite stays beside it, whether the nudge is on or off.
  On 2.1.319 and earlier the row holds one drawing, so a nudge still covers it
  while it shows.

When a session that showed a nudge ends, wait-breathe logs one line:

```
3 nudges, 2 taken this session
```

Claude Code is closing by then, so the line is not shown on screen and is
usually not saved in the session transcript. To read it, start Claude Code
with `--debug`. The line is in that session's debug log,
`~/.claude/debug/<session-id>.txt`, as
`[wait-breathe] $.ui.log: 3 nudges, 2 taken this session`. Each window counts
only the nudges it showed itself. All windows share the ten-minute cooldown,
though, so after a nudge in one window, the others wait out the same ten
minutes. A session that never showed a nudge logs nothing, not even a zero.

## Commands

| Command | What it does |
| --- | --- |
| `/breathe` | Turns the nudges on, or off again, and says which it is now |

```
wait-breathe: on · one quiet nudge once a turn runs 90s · /breathe again turns it off
wait-breathe: off · /breathe turns it on
```

(Claude Code puts the plugin's name in front of every reply, so the reply
itself starts at the state.)

If the setting cannot be changed, nothing moves and the reply says so, with
where else the switch lives:

```
wait-breathe: still off · the setting did not change (<the reason>) · /plugin → wait-breathe → Enable the breathing nudges
```

Turned on, the nudges start from the next turn, not one already running.
Turned off, nothing more shows from that moment. `/breathe` is also how to
find this mod again once the install screen has scrolled past, since there is
no pane to stumble into otherwise.

## Settings

| Option | Default | What it means |
| --- | --- | --- |
| `enabled` | `false` | Turn the nudges on. Off means zero output, ever. `/breathe` flips it. |
| `longTurnSeconds` | `90` | How long a single turn runs before one nudge appears. |

## What it does not do

- **No sensors, no biometrics, no timers outside the turn you are already
  waiting on.** It reads nothing about you — only how long the current turn
  has been running.
- **Nothing in a headless run.** A `claude -p` run, or an SDK session with
  nothing attached to draw on, arms no timer, saves no nudge and logs no
  session-end line, so it never uses up the cooldown your own sessions share.
- **No health claims.** Each nudge names an action, never a benefit. This is
  not medical advice and does not pretend to be.
- **No network, no account, no telemetry.** Everything it keeps lives in its
  own local store, the same as `bet-on-your-agent`'s record.
- **Nothing here blocks a turn.** A failure in this plugin never swallows a
  prompt or an edit — the hooks that would gate anything simply pass the call
  through.

## Developing

```
claude plugin validate .     # manifest and hooks, as the engine reads them
claude plugin test .         # 50 tests
```

The rotation, the cooldown, the session counting and the `/breathe` reply
lines live in `hooks/breathe.ts` with no engine dependency and are tested
directly; `hooks/register.tsx` is the hooks module and `types/index.d.ts` the
state contract. `tests/flow.test.tsx` drives the whole loop through the engine
with the mock clock, arming the threshold at `turn.start` and advancing past it
the way a real long turn would — including `/breathe` flipping the setting
both ways, and the nudge taking the shared row from a bet question or a ship
offer beneath it. `tests/store.test.tsx` checks that a failed store read is left unwritten,
that a failed write when a nudge is due shows nothing (so the same nudge cannot
come twice inside ten minutes), and that a record this mod cannot read is
replaced the next time a nudge is due.

## The first minute

Each room shows up by itself the first time it has something to say. Every
image below is a real capture of this build: Claude Code 2.1.311 in a scratch
repository, cut from the terminal as it was, never redrawn.


wait-breathe is the one plugin that starts off. Send `/breathe` to turn it on
(see [Install](../README.md#install) above); it answers `wait-breathe: on · one quiet nudge
once a turn runs 90s · /breathe again turns it off`. Once it is on, a single
turn running past `longTurnSeconds` (90s by default) gets one quiet line, never
more than one every ten minutes:

<img src="../docs/breathe-nudge.svg" width="600" alt="The row above the prompt: a grey breathe tag, posture check: reset how you are sitting, and b: Took it">

No health claim and no "you should": just the action, rotating so it is never
the same one twice running. Its tag stays grey, the quietest thing on the
screen. `/breathe` turns it on, and off again; the same switch is *Enable the
breathing nudges* under `/plugin` → wait-breathe.
