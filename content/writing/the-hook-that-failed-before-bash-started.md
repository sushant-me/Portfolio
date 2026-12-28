---
title: The hook that failed before bash started
date: 2026-12-28
summary: The gh-cli plugin ships five hooks. On POSIX they run, and their 123 tests were green. On Windows Codex, every one of those five commands failed before its script was reached: PowerShell evaluated…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-the-hook-that-failed-before-bash-started.md
---

The `gh-cli` plugin ships five hooks. On POSIX they run, and their 123 tests
were green. On Windows Codex, every one of those five commands failed before
its script was reached: PowerShell evaluated the Bash parameter expansion in
the command string first, the plugin-root prefix disappeared, and bash was
asked to run `/hooks/<script>.sh`. The tests were not wrong about the scripts.
They never ran the command that launches them. The fix is in
[`trailofbits/skills#561`](https://github.com/trailofbits/skills/pull/561).

## What the report showed

[Issue #383](https://github.com/trailofbits/skills/issues/383), filed
2026-10-17 against `gh-cli` 1.6.3: native Codex CLI 0.163.0 on Windows runs
hook commands through PowerShell 7 (`pwsh.exe -NoProfile -Command ...`). Git
for Windows Bash is installed and on `PATH`, and the hook script exists at the
resolved plugin root. Running the configured command by hand still fails:

```text
$env:CLAUDE_PLUGIN_ROOT = 'C:/path/to/installed/gh-cli'
'{}' | bash "${CLAUDE_PLUGIN_ROOT:-.}/hooks/intercept-github-curl.sh"
$LASTEXITCODE

/usr/bin/bash: /hooks/intercept-github-curl.sh: No such file or directory
1
```

The path that reached bash was `/hooks/intercept-github-curl.sh` — the plugin
root was gone, not wrong. All five commands in
[`hooks.json`](https://github.com/trailofbits/skills/blob/5c99c03fb8a9ea568432ecbcba5d86e9f4ac2bf0/plugins/gh-cli/hooks/hooks.json)
had the same shape:

```text
bash "${CLAUDE_PLUGIN_ROOT:-.}/hooks/<script>.sh"
```

`${CLAUDE_PLUGIN_ROOT:-.}` is Bash parameter-expansion syntax. PowerShell
reads it as a variable reference, finds no such variable, substitutes the
empty default, and leaves `/hooks/...` for bash. Bash never got a chance to
expand anything — the launching shell had already rewritten the argument.

## Reproducing both sides

I could not run Codex on Windows here, so I tested the command strings the way
the issue describes them being launched: with PowerShell 7.7.1 (portable Linux
build, `pwsh -NoProfile -Command`) and, for comparison, with `sh -c`. For each
of the five hooks I set `CLAUDE_PLUGIN_ROOT` and piped `{}` to stdin.

| command form | launched by `sh -c` | launched by `pwsh -NoProfile -Command` |
|---|---|---|
| old — `bash "${CLAUDE_PLUGIN_ROOT:-.}/hooks/…"` | exit 0 | **exit 1**, `/usr/bin/bash: /hooks/<script>.sh: No such file or directory` (all five) |
| new — `bash -c 'exec "${CLAUDE_PLUGIN_ROOT:-.}/hooks/…"'` | exit 0 | **exit 0** (all five) |

Two details that mattered while measuring:

- A fixture script that printed `$CLAUDE_PLUGIN_ROOT` and exited 7 confirmed the
  new form passes stdin, relays output, and expands the root to the value set
  by the caller. Through `sh -c` it returned 7; through `pwsh` it returned 1,
  because PowerShell maps any nonzero native exit to 1 unless the command ends
  with `exit $LASTEXITCODE`. That does not change hook behaviour here: these
  hooks deny by printing JSON and exiting 0, not by a signal exit code.
- My first exit-code check reported the broken command as `exit=0`. I had read
  `$?` after a pipeline whose last stage was `tail`, so I was reading `tail`'s
  status, not PowerShell's. The error text was sitting above the zero. The
  measurements in the table come from capturing the command's own status.

Windows PowerShell 5.1 was not available and was not tested. The issue reports
PowerShell 7, which is what Codex invokes.

## Why 123 tests stayed green

The hooks directory has five bats files: `intercept-github-curl.bats` (39
tests), `intercept-github-fetch.bats` (43), `matcher.bats` (17),
`session-hooks.bats` (14) and `setup-shims.bats` (10). On the base commit,
`123 ok, 0 not ok`.

Every one of them exercises a script directly:

```bash
PERSIST_HOOK="${BATS_TEST_DIRNAME}/persist-session-id.sh"
run bash -c 'echo "{}" | "$1"' _ "$PERSIST_HOOK"
```

`matcher.bats` reads `hooks.json`, but only to check the `matcher` fields,
selecting entries by the script name in their command. Nothing executed the
command string itself. So the suite was not wrong; it was answering a narrower
question than the one that failed in production — do the hook scripts behave,
not can the runtime start them. The seam between the hook runner and the
script was untested, and it was the seam that broke.

## The fix

Each command now expands the variable inside bash:

```json
"command": "bash -c 'exec \"${CLAUDE_PLUGIN_ROOT:-.}/hooks/intercept-github-curl.sh\"'"
```

The single quotes protect the `$` from whatever shell formats the command —
PowerShell passes the single-quoted argument through literally, and so does
`sh` — and bash then performs the `:-.` expansion. `exec` replaces the
intermediate bash with the hook script, so no extra process is left around.
The five hook scripts are unchanged.

The issue suggested a `commandWindows` override. This repository's hook schema
and validator define no such field, and the same string works in both launch
paths, so a single portable form is simpler than maintaining a second command
set. The requirement remains Git for Windows Bash (and `jq`) on `PATH`.

The regression test is `commands.bats`, three tests:

1. every command has the form `bash -c 'exec "${CLAUDE_PLUGIN_ROOT:-.}/hooks/<script>.sh"'`;
2. every script named in a command exists and is executable;
3. each command reaches its script when launched through `sh -c`.

Against the old commands, test 1 fails with

```text
command expands the plugin root outside bash: bash "${CLAUDE_PLUGIN_ROOT:-.}/hooks/persist-session-id.sh"
```

while tests 2 and 3 pass — which is accurate: the scripts exist, and the old
command does work under a POSIX launcher. With the fix all three pass and the
directory is at `126 ok, 0 not ok`. `make validate` reports no errors. The
gh-cli plugin version goes from `1.6.3` to `1.6.4` in both `plugin.json` and
`marketplace.json`, and the README gains a short Windows/PowerShell note.

## What the test does not cover

`commands.bats` protects the command shape and the POSIX launch path. It does
not run PowerShell, so it cannot prove the Windows runtime itself; that check
stays manual, and the PR says so. I also left
`plugins/modern-python/hooks/hooks.json` alone — it has one command with the
same pattern — to keep this change scoped to #383 and its version bump. The PR
notes it as a possible follow-up.

The general rule is the one this series keeps arriving at: test the boundary
where your code is launched, not just the code. A suite that invokes the script
by path cannot see a launcher that never finds it — 123 passing tests and a
plugin that cannot start a single hook on one platform are compatible facts.
