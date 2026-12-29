# wait-scope

<img src="./.claude-plugin/icon.svg" width="56" align="right" alt="wait-scope's icon">

A Claude Code plugin that warns when a turn edits files outside the scope you
set. **wait-scope shows what changed
outside what you asked for.** Local only. It only warns.

```
/plugin marketplace add jiuqiaoy/waitroom
```
```
/plugin install wait-scope@waitroom
```

This install stays on its own. The four rooms are `/plugin install waitroom@waitroom`.

## Setting the scope

Your globs are authoritative. Two places, the first one found wins:

1. **`.claude/wait-scope`** at the project root — one glob per line, blank
   lines and `#` comments ignored. A comma stays on the line, so
   `src/**/*.{ts,tsx}` is one glob:

   ```
   # this task
   src/auth/**
   tests/auth/*.test.ts
   docs
   ```

2. **Files in scope** under `/plugin` → wait-scope — comma-separated
   (`src/auth/**, docs`).

Globs are relative to the project root. `*` is the top level only, `src/*`
is the files directly in that folder, `**` crosses folders, `?` is one
character, and a bare folder name covers everything inside it. An edit
outside the project root is always outside.

If `.claude/wait-scope` is there but can't be read, the turn keeps the last
scope that file gave, or skips the check, and says so once. It does not
guess, and it does not use the setting in place of that file.

## What it shows

- **While a turn runs.** After each landed `Edit`, `Write`, `MultiEdit` or
  `NotebookEdit`, the status line says `2 outside scope` — counting only files
  outside your globs. Nothing at 0.
- **Once the turn ends.** The row above the prompt lists those files under
  `Changed outside what you asked for` (up to eight, then `N more files…`).
  `Close` puts it away; `Don't show again` turns it off.

### No scope set

With no file and no setting, wait-scope guesses from the paths your prompt
names (`fix src/auth/login.ts`, or a folder such as `fix src/auth`). Files
the turn edited outside those are listed at turn end marked `(guess)`. A
guess never reaches the status line and is never counted as outside scope.
A prompt that names no path, with no scope set, shows nothing at all.

## Limits

wait-scope only sees edits made through Claude Code's Edit, Write, MultiEdit
and NotebookEdit tools. Files written through Bash are not tracked. That
includes `echo >>`, `sed -i`, and scripts. They do not count toward
`N outside scope`, and they are not listed when the turn ends.

## What it never does

It never blocks a tool, never reverts or edits a file, makes no network call,
and sends no telemetry. It reads your scope file and the edit tools' own
paths, and nothing else.

`/wait-scope` turns the warning off, and the next `/wait-scope` turns it back
on — the same switch as *Warn when a turn edits outside the scope* under
`/plugin` → wait-scope.

## Develop

```sh
claude plugin validate ./wait-scope
claude plugin test     ./wait-scope   # 60 tests
```

## The first minute

Each room shows up by itself the first time it has something to say. Every
image below is a real capture of this build: Claude Code 2.1.311 in a scratch
repository, cut from the terminal as it was, never redrawn.


wait-scope shows what changed
outside what you asked for. Write the scope as globs, one per line, in
`.claude/wait-scope` at the project root (or comma-separated in the *Files in
scope* setting; the file wins). While a turn edits files outside those globs,
the status line says `N outside scope`; once the turn ends, the row lists
them under `Changed outside what you asked for`. With no scope set, the paths
your prompt names are only a guess: files outside them are listed marked
`(guess)`, and never counted on the status line. It never blocks an edit,
never reverts one, and makes no network call.
