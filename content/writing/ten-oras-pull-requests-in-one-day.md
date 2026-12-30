---
title: Ten ORAS pull requests in one day, and the two still open
date: 2026-12-28
summary: On 28 December 2026, ten pull requests I wrote for the ORAS registry tooling merged: two in the CLI and eight in oras-go, including a v2 backport. Two more CLI changes were open and green at the time
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-ten-oras-pull-requests-in-one-day.md
---

*Update, 30 December 2026: #2804 has since merged. #2806 remains open; two review rounds found regressions — required-flag completion in backup, restore and attach, unknown help topics, and remaining flag errors that still exited 1 — all fixed in the latest commits of the PR and awaiting re-review.*

On 28 December 2026, ten pull requests I wrote for the ORAS registry tooling
merged: two in the CLI and eight in `oras-go`, including a `v2` backport.
Two more CLI changes were open and green at the time of writing. The interesting part is not the
count. It is the shape of the changes that survived review, and the ones
that are still waiting.

## What merged

The two CLI changes:

- [oras#2796](https://github.com/oras-project/oras/pull/2796) restores the
  terminal cursor before the progress manager's `Close` returns. The
  unpatched binary left the cursor hidden in 9 of 600 pty runs; the patched
  one in 0 of 1,000, and a unit test blocks `Restore` until the order is
  proven.
- [oras#2807](https://github.com/oras-project/oras/pull/2807) unexports the
  five fields of `pullOptions`, a small part of the CLI cleanup in
  [#2280](https://github.com/oras-project/oras/issues/2280). Behaviour is
  unchanged.

The eight `oras-go` changes are one day of bug reports, each fixed with a
test that fails on the unpatched code:

- [oras-go#2001](https://github.com/oras-project/oras-go/pull/2001) compares
  `registries.conf` drop-in prefixes by lower-cased host, so a drop-in that
  differs only in case replaces the base entry and a `blocked = true` is not
  ignored.
- [oras-go#2002](https://github.com/oras-project/oras-go/pull/2002) releases
  the store lock before the `Tags` callback, so calling `Delete` or `GC` from
  inside it no longer deadlocks.
- [oras-go#2003](https://github.com/oras-project/oras-go/pull/2003) merges
  each `registries.conf` tier's main file and drop-ins in the documented
  order instead of letting drop-ins overwrite the user's main file.
- [oras-go#2004](https://github.com/oras-project/oras-go/pull/2004) validates
  `Login` against the normalized registry it stores the credential for, so a
  wrong password for `DOCKER.IO` cannot replace a valid Docker Hub entry.
- [oras-go#2005](https://github.com/oras-project/oras-go/pull/2005) makes
  `FetchAt` return an empty reader without an HTTP request for a zero-length
  blob at offset 0.
- [oras-go#2006](https://github.com/oras-project/oras-go/pull/2006) keeps
  `Delete` going past an already-missing dangling blob instead of stopping
  halfway; a missing node is success, a missing target is an error.
- [oras-go#2007](https://github.com/oras-project/oras-go/pull/2007) preserves
  error origins when a mount is declined: a source fetch stays a source
  `Fetch` error, a `PreCopy` error is returned unwrapped, an upload after a
  declined mount is a destination `Push` error, and a real mount failure
  stays a destination `Mount` error.
- [oras-go#2010](https://github.com/oras-project/oras-go/pull/2010) is the
  `v2` backport of #2007. A reviewer pointed out that `v2` had the same
  problem; the backport was prepared while #2007 was under review and opened
  once it merged.

The seven-bug group has its own writeup,
[Seven bugs in oras-go, and the boundaries they crossed](https://sushantpoudel2028.com.np/writing/seven-bugs-in-oras-go-and-the-boundaries-they-crossed),
and the cursor race has
[its own](https://sushantpoudel2028.com.np/writing/the-cursor-that-stayed-hidden-after-close).

## The two still open

Two ORAS CLI PRs were not merged at the time of writing. Both have their
checks green and both exist because a review comment asked for something the
first draft had assumed away.

**[oras#2804](https://github.com/oras-project/oras/pull/2804) names the JSON
metadata model types and adds golden output tests.** It started as a
refactor: the eight JSON handlers now construct named Go types instead of
anonymous maps, so a change to the JSON contract shows up in a named type
and in a golden file. Review turned it into a platform-correctness exercise:

- the goldens are checked out with CRLF on Windows, so the comparison
  normalizes the expected line endings;
- every `render*Golden` helper calls `t.Helper()`, which the `thelper`
  linter requires;
- four model types gained or corrected doc comments.

Then current `main` moved under it: [#2798](https://github.com/oras-project/oras/pull/2798)
added `registry` and `repository` to the `repo tags` JSON output, and
[#2808](https://github.com/oras-project/oras/pull/2808) made `OnAttached`
return an error. After the rebase the golden now includes both new fields,
the helper checks the `OnAttached` error, and the full suite is green. Five of the six review comments were
small; the sixth was a reminder that a test which only ever runs on Linux
is not testing the contract it claims to.

**[oras#2806](https://github.com/oras-project/oras/pull/2806) gives usage
errors exit code 2 and cancellation exit code 130, with SIGTERM handled like
SIGINT.** The first version classified flag parsing, option parsing and
argument checks. Review found the holes:

- Cobra validates required flags outside `FlagErrorFunc`, so
  `backup` without `--output` still exited 1. A new
  `oerrors.CheckRequiredFlags` marks `backup --output`, `restore --input`
  and `attach --artifact-type` as usage errors.
- Plenty of flag checks live in `PreRunE` rather than in `option.Parse`:
  `cp`'s mutually exclusive flags, `discover`'s `--depth`, `blob fetch`
  without `--output` or `--descriptor`, `manifest fetch`'s output checks,
  `push`'s recursive and stdin restrictions, `pull`'s `--max-unpack-size`,
  `restore`'s target and include parsing, and the repo `--limit` checks.
  They now return `oerrors.Usage` too.
- SIGTERM used to stop every blocking stdin read because the process died.
  With a signal handler it no longer did: `login --password-stdin` could
  stay blocked forever while the context was cancelled. Stdin reads now use
  a context-aware reader: secrets from stdin, login prompts, delete
  confirmations, and the streaming push paths. Two tests cancel the context
  and assert `context.Canceled`, and the login test asserts exit code 130.

Mid-review, `main` also moved: [#2805](https://github.com/oras-project/oras/pull/2805)
moved push validation into `pushOptions.Validate`. Resolving that conflict
meant keeping the new structure and marking the validation errors as usage
where they now live. Two lint passes followed: `errorlint` disliked both a
direct error comparison and a type assertion in a test that checked `Usage`
returns the same `*Error`; the fix uses `errors.As` for the typed check.

At the time of writing both PRs are green (11 checks pass, CodeQL skipped)
and waiting for a maintainer to merge them. I am not counting them as merged
until they are.

## What the day changed in my process

Four things held up across all ten merged PRs and the two open ones.

**The failing test comes first, and it has to fail for the right reason.**
For the cursor race the pty measurement made the bug visible, but the unit
test that blocks `Restore` is what proves the ordering property. For
`FetchAt` on a zero-length blob the test counts requests, so "fixed" means
the request is not sent rather than the error merely changing.

**A review comment is a requirement, not a suggestion.** On #2806 the three
comments each named a real path that bypassed the new exit codes; on #2804
the CRLF comment named a whole CI platform. Treating them as tests to add
was faster than arguing about scope.

**Rebase early, and expect the base to contain your conflict.** Three of the
six PRs needed a rebase onto a `main` that had merged a related refactor:
#2798 changed the repo-tags model, #2805 moved push validation, and
#2802/#2807 changed the tagged-reference and `pullOptions` code. A branch
that is green today can be uncompilable tomorrow without a single change to
its own files.

**Keep the public record honest.** The account counts are re-checked against
GitHub rather than typed once. When a PR opened, the "open" count went up;
when one merged, it moved; the two open PRs stay described as open. The
same rule applies to the writeups: #2796 is described as merged, and the
seven `oras-go` fixes are described as merged only after they were.

For the exact per-PR record, the PR links above are the source. The current
account snapshot at the time of writing is 98 merged pull requests and 36
open; ten of the merged PRs are ORAS, and the two ORAS CLI PRs above are
the remaining open ones.
