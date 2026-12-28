---
title: Five red checks, and what each of them meant
date: 2026-12-28
summary: Five scheduled checks on this account were red this morning, and they had five different causes. In none of them was the obvious reading — "the thing being checked is broken" — the whole story. Each…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-five-red-checks-and-what-each-of-them-meant.md
---

Five scheduled checks on this account were red this morning, and they had five
different causes. In none of them was the obvious reading — "the thing being
checked is broken" — the whole story. Each fix was verified by the check going
green on the run that had been failing.

## 1. A checker that had nothing left to check

The weekly `profile links` workflow in
[`sushant-me/sushant-me`](https://github.com/sushant-me/sushant-me/actions/workflows/profile-links.yml)
went red on 2026-11-13 and stayed red every week until today, with one line:

```
no release links found - expected at least one
```

On 2026-11-13 I rewrote the profile README
([`6ec970d`](https://github.com/sushant-me/sushant-me/commit/6ec970d)) for
scanability. The rewrite kept every tool but replaced the "Tools, at their
current release" section — which carried
`[v0.1.16](…/releases/tag/v0.1.16)` links — with project bullets that linked the
repository, not the release. The checker's contract is "every release link on
the profile is the latest release". With no links it refused to report success,
and said exactly why.

It was not reporting a broken page. It was reporting that the page no longer
made a claim it could verify. The fix restored one compact "Current releases:"
line with the six latest tags (agentbound v0.1.16, mcpaudit v0.1.3,
mcp-nameguard v0.4.9, policygate v0.1.1, tool-boundary-corpus v0.1.2,
trajectorycheck v0.1.2), each checked as the latest release by the workflow
([`04c7b5f`](https://github.com/sushant-me/sushant-me/commit/04c7b5f), run
success).

## 2. A 503 that was not an absence

The weekly `verify claims` run failed today with a traceback ending in
`urllib.error.HTTPError: HTTP Error 503: Backend.max_conn reached`, at the
`check_actions.py` call that fetches an `action.yml` from
raw.githubusercontent.com. The file was there.

The function already carried the right sentence for `URLError` — a network
failure is not evidence that the file is absent — and returned `None` only for
400/404. A 503 is the edge refusing a connection, not the repository answering.
It now retries 500/502/503/504 four times with backoff (2s, 4s, 8s), still
raises if the 5xx persists, and still treats 404 as absence
([`09a7687`](https://github.com/sushant-me/reputation/commit/09a7687), run
success).

Earlier weekly runs of this workflow had failed for a real reason — claim drift,
where one claim watched a set of issues that had closed. That was fixed
separately today in
[`3a6be0f`](https://github.com/sushant-me/reputation/commit/3a6be0f). The 503 was
the remaining failure.

## 3. The estate outgrew the numbers, and the scan refused to pretend

The weekly `secret scan` had been red since 2026-11-02 with
`truncated (global): 24 repo(s)` and `truncated (per-repo): 1 repo(s) hit the
800-file cap`.

That is the scanner's fail-closed behaviour working. Measured on 2026-12-28, the
account holds **106 owned non-fork repositories and 12,049 candidate files**. One
new repository, `skills-and-agents` (a vendored archive: 1,450 skill directories,
9,283 entries), holds **8,038** of them. The caps were set when the account had
87 repositories and 3,301 files, so the scan was refusing to call the estate
clean — a partial scan is not evidence of a clean account.

Three changes:

- content reads moved from the GitHub contents API to
  raw.githubusercontent.com, which does not spend the 5,000/hour core budget; the
  API is now used only for the repository list and one tree per repository
  (~110 requests);
- the caps were raised to 10,000 per repository and 16,000 total, above the
  measured estate;
- content is fetched with a 16-worker pool — measured **435 ms/file serial**
  (~87 minutes for 12,049 files) against **18 ms/file** (~4 minutes).

Then the scan ran to completion and reported 100 matches: 67 in
`skills-and-agents` across 44 files, and 33 in two new projects (`agentiam`,
`auditmcp`). Reading them showed documentation placeholders, not credentials:
AWS's published `AKIAIOSFODNN7EXAMPLE`, bare PEM headers in markdown tables,
`changeme`/super-secret tutorials, sample JWTs, and `ghp_test+`/`sk_test_`/`demo_`
fixture values. The scanner has an allowlist where every entry carries a reason;
five vendored third-party collections (67 matches) and eleven test/demo/benchmark
paths (33 matches) went in with the measured evidence, while project-written
skills remain in scope.

Result, in CI: **12,045 files read, 100 of 106 repositories** (4 empty repos, 2
with no candidate files), **zero findings**.

## 4. A formatting gate hiding everything behind it

`enhancing-guard`'s open-source repository
([`sushant-me/enhancing-guard`](https://github.com/sushant-me/enhancing-guard))
failed CI on every run since its first on 2026-12-17. The failed step was always
`gofmt`: 89 tracked `.go` files were not gofmt-formatted, and because gofmt came
first, `go build`, `go vet`, `go test`, the online index scripts and
`go test -race` were all skipped behind it.

Running gofmt with the pinned toolchain (go.mod says `go 1.26.10`) changed 89
files, 132 lines, formatting only
([`20a3a25`](https://github.com/sushant-me/enhancing-guard/commit/20a3a25)).
Then the next layer surfaced: `go test ./...` failed at
`server/skill_library_test.go:171` with `library total=0, want >=600`. The 600+
skills live under `skills/_library/`, which is gitignored operator data — 1,405
skill directories locally, absent from a clean checkout and from CI. Two sibling
tests in the same file already skipped when it was missing; this one did not.
Adding the same guard ([`1fef265`](https://github.com/sushant-me/enhancing-guard/commit/1fef265))
was verified both ways: with the library present all four tests pass; in a clean
worktree of the tracked tree they skip and the package reports PASS.

CI on 1fef265: shell success, go success (gofmt, build, vet, go test, online
index scripts, go test -race), web success.

## 5. A smoke test asserting a page that no longer existed

`sahayogi`'s nightly `Live checks` were red every night since 2026-11-25. The
smoke test drives the deployed app and reported:

```
PASS  shell renders          title "Ask — Sahayogi hybrid study assistant", 4 nav buttons
FAIL  Ask renders            expected "Nothing asked yet" and an "Ask —" heading
FAIL  Quiz renders           expected "STUDY NOTES" and an "Quiz —" heading
FAIL  History renders        expected "CHATS" and an "History —" heading
FAIL  Settings renders       expected "SELF-CHECK" and an "Settings —" heading
PASS  in-app self-check      6 pass, 0 fail
```

The app was up — the shell and its own self-check passed. The 2026-11-25
redesign (the commit before the first red run) replaced those four
labels/headings with "Ask anything.", "Study notes", "Chats" and "Self-check";
the smoke script still asserted the old copy. Updated the four expectations
([`14a2498`](https://github.com/sushant-me/sahayogi/commit/14a2498)) and verified
against the live deployment at hackthon-dcdf7.web.app: smoke 6/6, walkthrough 6/6
beats, accessibility audit clean. Live checks run success.

## What the five had in common

A red badge is a question, not an answer. Each of these was one of:

- **the check could not run** — the 503 from the edge, which says nothing about
  the file;
- **the check could not see** — the estate outgrew the caps, and the scanner
  would rather fail than claim clean over 24 repositories it never opened;
- **the check asserted a contract the project had moved past** — release links
  the README rewrite dropped, a page copy the redesign replaced, a personal
  skill library the test assumed was present.

In four of the five the thing being checked was healthy; the app, the profile and
the files were fine. The one genuine defect — a repository's CI never having
reached its build and tests because formatting failed first — was invisible until
the first gate was fixed.

What I did not do is as much of the fix as what I did: no check was disabled, no
failing test was deleted, the caps were raised only after measuring the estate,
and every allowlist entry carries a measurement rather than a shrug.
