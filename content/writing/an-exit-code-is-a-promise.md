---
title: An exit code is a promise
date: 2026-12-28
summary: A CLI has a second output format that scripts depend on: the number it exits with. ORAS printed 1 for every error. Usage errors, registry failures, a cancelled read, an unknown command and a SIGTERM…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-an-exit-code-is-a-promise.md
---

A CLI has a second output format that scripts depend on: the number it exits
with. ORAS printed `1` for every error. Usage errors, registry failures, a
cancelled read, an unknown command and a SIGTERM all looked the same to the
shell. The issue is
[oras-project/oras#2791](https://github.com/oras-project/oras/issues/2791); the
pull request is
[#2806](https://github.com/oras-project/oras/pull/2806), approved by the
maintainer and green as I write this.

The proposal was small: usage errors exit `2`, cancellation exits `130`,
everything else stays `1`, and handle SIGTERM alongside SIGINT. The useful part
was what the review found between `1` and the right number.

## The shape of the change

`oerrors.Error` gained a `Code` field, and `ExitCode(err)` maps an error to the
process exit code. `0` for no error; `130` for `context.Canceled`; `2` for a
usage error — a Cobra flag-parsing failure, an `option.Parse` validation error,
a positional-argument check, or an existing error carrying a `Usage` line; `1`
for everything else. `main.go` now uses `signal.NotifyContext` with
`os.Interrupt` and `syscall.SIGTERM`, stops listening once the first signal
arrives so a second Ctrl-C terminates the process, and exits with
`oerrors.ExitCode`.

That part was a day's work. The rest was the review.

## Unknown commands never reached the exit-code mapping

Cobra finds commands before it runs argument validation. For a root command
with subcommands and no `Args` validator, `Command.Find` calls `legacyArgs`,
which returns a plain `unknown command ...` error from the lookup itself. That
error is not an `*oerrors.Error`; `ExitCode` sees a plain error and returns `1`.
My first PR body said exactly that out loud — I had not special-cased the
message — and the maintainer replied with the obvious point: the issue says
usage errors exit `2`, and an unknown command is a usage error.

Making the root and the group commands (`blob`, `manifest`, `manifest index`,
`repo`) runnable lets their `RunE` receive the leftover arguments and return a
usage error, with the same `unknown command "<arg>" for "<path>"` text and
suggestions Cobra uses. A group with no arguments prints its help. The helper is
small:

```go
func Group(cmd *cobra.Command) *cobra.Command {
	cmd.Args = cobra.ArbitraryArgs
	cmd.RunE = func(cmd *cobra.Command, args []string) error {
		if len(args) == 0 {
			return cmd.Help()
		}
		return unknownCommandError(cmd, args[0])
	}
	return cmd
}
```

Making a parent command runnable changes its help output: Cobra's default usage
template prints the runnable usage line and then the subcommand line, so the
group would show its usage twice. The fix narrows the template's runnable branch
to leaf commands, leaving subcommand groups with the single
`oras repo [command]` line they had before. I compared `--help` for every command,
the four shell-completion scripts and `__complete` output before and after:
byte-identical. The only thing that changed is the exit code for an
unknown command: `oras bogus` went from `1` to `2`, and `oras repo bogus` from
`0` to `2`.

## Cancellation could look like a clean end of input

Review comment two was on `internal/io`:

> Cancellation also closes `chunks`, so truncated input can look like a clean
> EOF.

`NewContextReader` runs the blocking read in a goroutine and forwards bytes on
`chunks`; the goroutine closes `chunks` on return. `Read` selected between
`ctx.Done()` and `chunks`. If cancellation had closed the channel, the select
could take the closed-channel case and return `io.EOF`, so a caller reading a
secret from stdin would see a short value and no error instead of cancellation.
The fix checks the context before reporting EOF:

```go
case res, ok := <-cr.chunks:
	if !ok {
		if err := cr.ctx.Err(); err != nil {
			return 0, err
		}
		return 0, io.EOF
	}
```

The deterministic test needed some care: with a real canceled context, the
select could pick either ready case. `TestContextReader_ReadClosedChunks` uses a
context value whose `Done()` hides the channel while `Err()` still reports
cancellation, so the select must take the closed channel and the code must
inspect the context itself. On the previous head the test fails with
`Read() error = EOF, want context canceled`; normal end of input still returns
`io.EOF`.

## Input failures are not usage errors

An earlier review round caught that `option.Parse` wrapped every error from a
parser as a usage error. That is right for an invalid flag, and wrong for
`--password-stdin` when stdin fails, or an unreadable `--annotation-file`:
those are runtime I/O failures and must stay `1`. Only validation errors are
usage errors now; `TestInputErrorsExitWithCode1` drives the real root command
with a failing stdin reader and a missing annotation file.

Two related fixes came from the same round. `NewContextReader` started its
background read as soon as it was constructed, so an unused reader still ate
stdin — a problem for `while read` loops. It now starts on first `Read`.
And `readLine` in `login.go` called `term.ReadPassword`, whose deferred terminal
restore never runs if the read is cancelled. It now captures the terminal state
with `term.GetState` before starting and restores it with `term.Restore` on
`ctx.Done()`, so a cancelled password prompt does not leave echo off.

## What was checked

- `go test ./...` — 46 packages; `go vet ./...`; `gofmt -s`; a Windows build;
  `go test -race` on the touched packages.
- The real binary: `oras cp` → 2 (missing arguments), `oras bogus` → 2,
  `oras repo bogus` → 2, `oras manifest index bogus` → 2,
  `oras push --no-such-flag` → 2, `oras pull --format bogus ...` → 2;
  `oras`, `oras --help`, `oras repo`, `oras manifest index` and `oras version`
  → 0.
- The PR's CI is 11 passing checks and the optional CodeQL skip; the e2e-k8s
  suite passed.

## The rule

An exit code is an API, and it belongs to the path that produced the error, not
to the type I intended to return. The unknown command, the cancelled secret read
and the unreadable annotation file were all real errors that never reached my
mapping, or reached it wrapped as the wrong kind of error. The unit tests for
`ExitCode` were green throughout; what found the gaps was running the real root
command with the inputs that produce them.

The PR has one maintainer approval. Two later review rounds found regressions — required-flag completion in backup, restore and attach, unknown help topics, and remaining flag conflicts that still exited 1 — which are fixed in the latest commits of the PR and awaiting re-review. The related
status-stream change is described in
[stdout is for data, stderr is for progress](stdout-is-for-data-stderr-is-for-progress.md).
