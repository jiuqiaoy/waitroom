# Install

```sh
claude plugin marketplace add jiuqiaoy/waitroom
claude plugin install bet-on-your-agent@waitroom
claude plugin install wait-breathe@waitroom
claude plugin install wait-ship@waitroom
```

Star it on GitHub if it earned it.

That installs bet-on-your-agent, wait-breathe, and wait-ship.

You can also install the three-room bundle in one step (bet-on-your-agent, wait-ship, and wait-breathe):

```sh
claude plugin marketplace add jiuqiaoy/waitroom && claude plugin install waitroom@waitroom
```

Core room on its own install (not in the three-room bundle):

```sh
claude plugin install wait-notify@waitroom
```

wait-notify is **macOS only**. After install and a restart, it sends a native notification when Claude is blocked on you (a permission or a question) and you're away from the terminal. Silent while you're active there. One reminder after 3 minutes, then quiet. [What it does](../wait-notify).

Optional rooms:

```sh
claude plugin install wait-scope@waitroom
claude plugin install wait-secret@waitroom
claude plugin install wait-ping@waitroom
claude plugin install wait-anchor@waitroom
claude plugin install wait-cards@waitroom
claude plugin install wait-focus@waitroom
claude plugin install wait-chore@waitroom
claude plugin install wait-word@waitroom
claude plugin install wait-loop@waitroom
```

wait-scope warns when a turn edits outside the globs in `.claude/wait-scope` (or *Files in scope*). Only warns. [What it shows](../wait-scope).

wait-secret flags lines a turn wrote that look like a key or token. Masked, local regex. Only warns. [What it shows](../wait-secret).

wait-ping is the legacy notifier: local OS notification when a long turn ends or a permission confirm is waiting. Prefer wait-notify on macOS. [What it sends](../wait-ping).

wait-anchor keeps a note you set: the goal, and what to check when you come back. Quiet until `/anchor`. It needs Claude Code 2.1.318 or later. [Leave a note for future you](../wait-anchor).

wait-cards shows one flashcard from a deck you write in `~/.waitroom/cards.md`, and stays quiet until that file has cards. [One card per wait](../wait-cards).

wait-focus watches one to three paths you name with `/wait-focus`. After a turn, the status line says whether each one was touched. It only reports. It needs a git repository to have anything to say, and Claude Code 2.1.318 or later. [Name it](../wait-focus).

wait-chore shows the oldest TODO or FIXME in your repo while Claude works, then the file, line and age when the turn ends. A local branch already merged into the default branch is named during the wait, and `git branch -d` is suggested after, never run. It needs a git repository, and Claude Code 2.1.319 or later. [One old TODO](../wait-chore).

wait-word gives you a five-letter word from your repo's identifiers to guess while Claude works. You get six tries with `/word <guess>`, and each letter is marked. If the turn ends unsolved, one log line names the word. It only reads tracked files, skips vendor and generated files and anything that looks like a key, and writes nothing. It needs a git repository, and Claude Code 2.1.319 or later. [Guess one](../wait-word).

wait-loop says on the status line when Claude runs the same Bash command and it fails three times in a row in one turn, with the count. It only reports, keeps no history, and starts again each turn. `/wait-loop off` turns it off. It needs Claude Code 2.1.319 or later. [See the line](../wait-loop).

Then start Claude Code (restart it, if it was already running). Each room runs
on its defaults — no key, no service, nothing written to your repository.
wait-breathe stays off until you send `/breathe`. The installer's `userConfig
options not yet set` lines are fine: every option has a working default
([more](#what-the-installer-says-on-the-way-in)).

Already at the Claude Code prompt? Send the marketplace add, then each
`/plugin install …@waitroom` as its own message, and save the install screen
as it is.

Those commands are safe to run again: adding a marketplace that is already
there, or installing a plugin that already is, changes nothing.

## Or install one room

```sh
claude plugin install bet-on-your-agent@waitroom
claude plugin install wait-ship@waitroom
claude plugin install wait-breathe@waitroom
claude plugin install wait-notify@waitroom
claude plugin install wait-ping@waitroom
```

The marketplace add in the block above still comes first. At the prompt, each
of those is its own message: `/plugin install bet-on-your-agent@waitroom`, and
the same shape for the others.

Every plugin here needs **Claude Code 2.1.291 or later** — `claude --version` says which you
have, `claude update` moves you on. An older build installs it without
complaint and then shows it as `failed to load`; see
[If a plugin shows an error](troubleshooting.md#if-a-plugin-shows-an-error).
**wait-anchor needs 2.1.318 or later.**

The one-liner adds the marketplace from its repository path,
`jiuqiaoy/waitroom`. From then on the marketplace goes by its name,
**`waitroom`**, the part after the `@`. `waitroom@waitroom` is the three-room
bundle (bet-on-your-agent, wait-ship, wait-breathe).

You may also see `/plugin install waitroom --marketplace jiuqiaoy/waitroom`.
It works once. Sent again, it answers `Plugin "waitroom" not found in any
marketplace`, because by then `--marketplace` wants the name `waitroom`, not
the repository path. The commands above have no such trap.

## Updating

Run these at the prompt, then **restart Claude Code** — an update is written to
disk straight away but only loaded by the next session:

```
/plugin marketplace update waitroom
/plugin update waitroom@waitroom
/plugin update bet-on-your-agent@waitroom
/plugin update wait-ship@waitroom
/plugin update wait-breathe@waitroom
/plugin update wait-ping@waitroom
/plugin update wait-scope@waitroom
/plugin update wait-secret@waitroom
/plugin update wait-anchor@waitroom
/plugin update wait-cards@waitroom
/plugin update wait-focus@waitroom
/plugin update wait-chore@waitroom
/plugin update wait-word@waitroom
/plugin update wait-loop@waitroom
```

`/plugin update waitroom@waitroom` picks up a room newly added to that install.
Each room still updates on its own line. Each reports `updated from` the old
version `to` the new one, or `already at the latest version` for a mod that
has not changed. What changed, and in which mod, is in
[CHANGELOG.md](../CHANGELOG.md); if one it lists as changed still says it is at
the latest version, the marketplace was not refreshed yet, so run the first
line again.

## If waitroom fails after a marketplace update

If you installed `waitroom@waitroom` when it still depended on the `wait-review` plugin, then ran a marketplace update after that plugin was removed, you may see:

```
Dependency "wait-review@waitroom" is not installed
```

The `wait-review` plugin was removed on purpose. That is not the old marketplace once named `wait-review` (see [Coming from the old name](#coming-from-the-old-name)). Update the marketplace, then the bundle. You do not uninstall `waitroom@waitroom`, and you do not install it again.

```bash
claude plugin marketplace update waitroom
claude plugin update waitroom@waitroom
```

You should see `Plugin "waitroom" updated from 0.1.1 to 0.1.2 for scope user. Restart to apply changes.` Restart Claude Code once. waitroom loads again and keeps bet-on-your-agent, wait-ship, and wait-breathe.

`wait-review`, `wait-changed`, and `wait-shell` stay installed locally and show as disabled (or "Removed from the waitroom marketplace"). While they are still installed, `claude plugin prune` refuses to run (`Skipped — cannot determine orphans: … failed to load. Fix or uninstall, then retry.`). Uninstall those three first:

```bash
claude plugin uninstall wait-review@waitroom
claude plugin uninstall wait-changed@waitroom
claude plugin uninstall wait-shell@waitroom
```

## Coming from the old name

The repository was called `Plugin`, and the marketplace `wait-mods` (in the
very first release, `wait-review`). If you installed under one of those, the
stale marketplace is still registered and has to go before the new one can take
its place. `/plugin marketplace list` shows which you have. Removing a
marketplace uninstalls the plugins that came from it, so remove the old one,
then install again:

```
/plugin marketplace remove wait-mods
/plugin marketplace add jiuqiaoy/waitroom
/plugin install waitroom@waitroom
```

(From the first release, the first line is `/plugin marketplace remove
wait-review` instead.) Leave the old one in place and one of the two copies
reports `holds the same plugin name and comes first` — see
[If a plugin shows an error](troubleshooting.md#if-a-plugin-shows-an-error).

bet-on-your-agent's record does not come with it: each install keeps its own,
so your calibration starts fresh under the new name.

## Screenshots

<p align="center">
  <img src="bet-forecast.svg" width="220" alt="The bet-on-your-agent row: a forecast and the keys 1 through 5, plus skip">
  <img src="ship-offer.svg" width="220" alt="The wait-ship row: drafted commit, PR, and changelog, with accept, more, and skip">
  <img src="breathe-nudge.svg" width="220" alt="The wait-breathe row: one quiet posture check and the key b">
</p>

<p align="center"><em>Real captures from this build, not pixel mockups. The rooms list is in <a href="../README.md#rooms">Rooms</a>.</em></p>

<!--
  Optional pixel screenshot strip, when Design ships stills:
  ads/assets/screenshots/readme-shot-bet.png
  ads/assets/screenshots/readme-shot-ship.png
  ads/assets/screenshots/readme-shot-breathe.png
-->

## Requirements

- **Claude Code 2.1.291 or later, run interactively** — the current stable
  release, 2.1.304, is fine. Checked live on 2.1.291, 2.1.292, 2.1.300,
  2.1.302 and 2.1.304. Older builds do not run them, and `claude update` is the fix:
  - before 2.1.242, the plugins show `failed to load` (below);
  - 2.1.242 to 2.1.280 install them but reject their hooks module, which uses
    state helpers those builds predate (`claude plugin validate` says so on
    2.1.242, 2.1.260 and 2.1.280);
  - 2.1.281 to 2.1.290 accept the module but were not run live.
- **wait-anchor needs Claude Code 2.1.318 or later.**
- **wait-focus needs Claude Code 2.1.318 or later**, and a git repository. Outside one, the list can still be saved and a turn stays quiet.
- **wait-chore needs Claude Code 2.1.319 or later**, and a git repository. Outside one, a turn stays quiet.
- **wait-word needs Claude Code 2.1.319 or later**, and a git repository. Outside one, a turn stays quiet.
- **wait-loop needs Claude Code 2.1.319 or later.** It works anywhere, in a git repository or not.
- **A git repository** for wait-ship. It reads the diff, so outside one it has
  nothing to show. bet-on-your-agent, wait-breathe, and wait-ping work anywhere.
- Plugins that hook Claude Code's own events are **early access**. See
  [If a plugin shows an error](troubleshooting.md#if-a-plugin-shows-an-error).

## What the installer says on the way in

**"4 userConfig options not yet set"** is informational: every option has a
working default and the plugin runs on them — the debug log puts it as `every
option is its default`. Configure them to change something, not to get started.
