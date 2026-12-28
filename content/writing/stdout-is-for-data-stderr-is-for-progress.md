---
title: stdout is for data, stderr is for progress
date: 2026-12-28
summary: When oras push --format json ran without a terminal, the JSON on stdout was clean — and the progress was gone. The display layer kept stdout clean by throwing progress away. The fix puts progress on…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-stdout-is-for-data-stderr-is-for-progress.md
---

When `oras push --format json` ran without a terminal, the JSON on stdout was
clean — and the progress was gone. The display layer kept stdout clean by
throwing progress away. The fix puts progress on stderr instead, where progress
belongs, and keeps stdout for metadata and content.

The issue is
[oras-project/oras#2785](https://github.com/oras-project/oras/issues/2785); the
pull request is
[#2818](https://github.com/oras-project/oras/pull/2818), approved by the
maintainer and green as I write this.

## Why progress was being discarded

The CLI always had two kinds of output on stdout: the metadata a script wants
(`Pushed`, `Digest:`, a JSON object, raw manifest bytes) and the running
commentary a person wants (`Uploading`, `Downloaded`, `Verified`). When stderr
was a terminal, the TTY handler drew progress bars there, and stdout stayed
clean. When stderr was not a terminal, a text status handler wrote the running
commentary to stdout.

Keeping `--format json` parseable then required a rule in the display layer:

```go
if tty != nil {
	statusHandler = status.NewTTYPushHandler(tty, fetcher)
} else if format.Type == option.FormatTypeText.Name {
	statusHandler = status.NewTextPushHandler(printer, fetcher)
} else {
	statusHandler = status.NewDiscardHandler()
}
```

So `oras push --format json` in CI, or `oras check --format json`, printed no
progress at all: not a fainter log, not a line per layer, nothing. The same
happened for `go-template` output on any command that had status. The comment
above the discard handler in the issue said it directly: the user loses all
progress output.

A terminal already treated the two streams as separate — the progress bar lives
on stderr. The non-terminal path had not been given that separation.

## The change

`output.Printer` now has a `Status()` view that writes to the printer's error
stream, and status handlers use it while metadata handlers keep the original
printer:

```go
func (p *Printer) Status() *Printer {
	return &Printer{
		Verbose: p.Verbose,
		out:     p.err,
		err:     p.err,
		lock:    p.lock,
	}
}
```

The two printers share a mutex. When stdout and stderr are redirected to the
same file or pipe, their writes stay serialized as they were when everything
went through one writer. `option.Common.Parse` now builds the printer with
`cmd.ErrOrStderr()` instead of an output-writing fallback, so the error stream is
the command's actual stderr.

The display factories stopped choosing a discard handler based on the format.
The status side is now just: a terminal draws progress bars on stderr;
otherwise, text status lines go to stderr. The metadata side still chooses
between text, JSON and templates. A `--format json` run and a plain-text run
now both show progress, and only the stdout side differs.

Output-redirection flags keep their quieter contract: `--output -` on a manifest
or index command, and `--descriptor`, still write only the requested content or
descriptor to stdout and do not emit text status. The change is about progress
being independent of the metadata format, not about adding noise to commands
whose stdout is a payload.

## The tests knew where every line used to be

Unit tests for the handlers passed without changes because each handler test
hands the handler its own printer and inspects that writer. The command-level
tests had opinions about where status lines lived, though, and the end-to-end
suite had a helper that encoded the old world:

```go
func (opts *ExecOption) MatchStatus(...) *ExecOption {
	opts.stdout = append(opts.stdout, match.NewStatusMatcher(...))
	return opts
}
```

`MatchStatus` matched stdout. Moving status to stderr made every one of its uses
expect the lines in the wrong buffer. Changing that one line to `opts.stderr` —
matching the helper's actual purpose — corrected the assumption in one place.

The rest were direct assertions. Some checked only metadata and needed no
change. Some had status words mixed with stdout metadata:
`MatchKeyWords("Updated", "Pushed", ref, "Digest:")` became
`MatchKeyWords("Digest:")` plus
`MatchErrKeyWords("Updated", "Pushed", ref)`. The `check` tests were split the
same way: `"Verified"` and per-node digests belong on stderr; `"Checked 4 nodes:
4 verified, 0 failed"` belongs on stdout. A `blob push` test's `"Uploaded"`,
`"Exists"` and the mount test's `"Mounted"` moved to `MatchErrKeyWords`. The
backports tests that asserted `Pushed`/`Updated` on stdout for a manifest update
did the same.

That split is the part I would keep from this round: a helper named
`MatchStatus` was not evidence about streams; it was a hard-coded assumption
about stdout. It was easy to test the new behavior by checking stderr, but the
important part was finding the status assertions that did not contain a word
like "status" at all — the check digests and the `Fetched`/`Pushed` lines for
manifest index creation — and moving those too.

I ran the full local e2e suite against the five Docker registries the repository
provides, not just the focused specs, because that helper sits underneath
`attach`, `cp`, `backup`, `restore`, `pull`, `push`, `manifest` and `check`.
Three suites passed. The binary checks on an OCI layout confirmed:

```text
oras push --oci-layout --format json layout:v1 hi.txt
  stdout: valid JSON metadata only
  stderr: Preparing/Uploading/Uploaded progress

oras pull --oci-layout layout:v1 -o out
  stdout: Pulled/Digest metadata
  stderr: Downloading/Downloaded progress

oras check --oci-layout --format json layout:v1
  stdout: JSON result only
  stderr: Verified per-node progress
```

The other checks were `go test ./...` (46 packages), `go vet ./...`, `gofmt -s`,
the race tests on the touched packages, and a Windows build.

## The rule

A stream is an API. Once scripts parse stdout, where a line is printed is part of
the contract, and a test that searches only one stream quietly stops testing the
moment the line moves. The old unit tests were green because they tested each
handler directly; the old e2e helper was green because it had written the wrong
assumption into one line. The change was small — a printer view, a shared lock,
removing the format check — but it was not finished until every assertion that
described the old stream had been found and split by which reader it serves.

The PR is approved and awaiting merge; the issue was
[#2785](https://github.com/oras-project/oras/issues/2785), and the discussion of
the broader CLI cleanup is [#2280](https://github.com/oras-project/oras/issues/2280).
