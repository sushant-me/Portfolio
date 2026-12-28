---
title: Seven bugs in oras-go, and the boundaries they crossed
date: 2026-12-28
summary: In one day, six bug reports from thisis-manan and one from TanvirTian landed against oras-go, the Go library behind the ORAS registry tooling. I fixed all seven, each with a regression test that…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-seven-bugs-in-oras-go-and-the-boundaries-they-crossed.md
---

In one day, six bug reports from `thisis-manan` and one from `TanvirTian`
landed against `oras-go`, the Go library behind the ORAS registry tooling.
I fixed all seven, each with a regression test that fails on the unpatched
code. Two have since merged ([#2001](https://github.com/oras-project/oras-go/pull/2001) and [#2007](https://github.com/oras-project/oras-go/pull/2007)); the other five are open. What makes them
worth reading together is that they are not seven unrelated typos. Five of
them are a boundary between two pieces of code that each assumed a slightly
different fact.

## 1. Two names for the same registry

Two of the bugs are about identity.

**A blocked registry that was not blocked**
([#1999](https://github.com/oras-project/oras-go/issues/1999),
[PR #2001](https://github.com/oras-project/oras-go/pull/2001)). In
`registries.conf`, a drop-in replaces a base entry with the same `prefix`.
The merge compared prefixes exactly, while `matchesPrefix` already compared
hosts case-insensitively. A drop-in with `prefix = "Registry.example.com"`
and `blocked = true` therefore did not replace `registry.example.com`;
both entries stayed, and `FindRegistry`'s tie-break kept the first (base)
entry. The block was ignored.

`mergeRegistriesConfig` now compares `lowerHost` on both sides. The new table
test covers host case, host and port case, wildcard hosts, and a repository
path whose case must stay significant. On unpatched code the first three
fail with `len(Registries) = 2, want 1`.

**A password validated somewhere else**
([#1995](https://github.com/oras-project/oras-go/issues/1995),
[PR #2004](https://github.com/oras-project/oras-go/pull/2004)). `Login`
validated with `Ping` against `Reference.Host()` and stored under the key
from `Reference.Resource()`. `Host()` maps only the exact lower-case
`docker.io` to `registry-1.docker.io`; `Resource()` lower-cases the registry.
For a directly constructed `DOCKER.IO`, the ping went to an upper-case host
that the report says redirects to a `200` page without a challenge, while the
credential was stored under the Docker Hub key. A wrong password could
replace a valid credential. `Login` now normalizes the registry before the
ping, so validation and storage use the same name. The test models both
endpoints with a fake transport; unpatched, `Login` returns `nil` and
overwrites the valid credential. The full story is in
[Validated against one host, stored under another](2026-12-28-validated-against-one-host-stored-under-another.md).

## 2. The order the files are read

**A user config overridden by a system drop-in**
([#1998](https://github.com/oras-project/oras-go/issues/1998),
[PR #2003](https://github.com/oras-project/oras-go/pull/2003)). The
`StrategyContainersImage` documentation gives the merge order: system main,
system drop-ins, user main, user drop-ins. The implementation merged all
main files first, then all drop-in directories, so a system drop-in landed
after the user's `registries.conf` and overrode it.

The loader now walks both lists by tier, loading a tier's main file and
then its drop-ins. A `stubResolver` test reproduces the disagreement: on
unpatched code `FindRegistry().Location` is `"system-drop-in"` where the
documented order gives `"user-main"`. UAPI's first-found-wins path is
unchanged.

## 3. A lock held across the caller's code

([#1996](https://github.com/oras-project/oras-go/issues/1996),
[PR #2002](https://github.com/oras-project/oras-go/pull/2002)).
`Store.Tags` held the store's read lock while it ran the callback. `Delete`
and `GC` take the write lock, so calling either from the callback waited
forever; a writer waiting for the lock could also block callbacks that call
`Tag` or `Resolve`.

The tag snapshot is now collected under the lock, the lock is released, and
the callback runs afterwards. The test calls `Tags` in a goroutine and from
the callback calls `Delete` and `GC`, with a five-second timeout so the
unpatched deadlock is a test failure rather than a hang. That test fails on
unpatched code with `Store.Tags() deadlocked while its callback called Delete
and GC`.

## 4. Missing is not the same as failed

**Delete stopped at the first missing dangling blob**
([#2000](https://github.com/oras-project/oras-go/issues/2000),
[PR #2006](https://github.com/oras-project/oras-go/pull/2006)). With
`AutoGC`, `Store.Delete` removes the requested manifest and then the blobs
left dangling. If one of those blobs was already missing, `storage.Delete`
returned `ErrNotFound` and `Delete` returned at once. The manifest and its
tag were already gone, so a retry also failed with `ErrNotFound`, and the
remaining blobs stayed.

`Store.delete` now returns the graph successors it removed even when the
file is missing, and `Delete` treats `ErrNotFound` for a **dangling** node as
already deleted: it continues with the rest of the queue. `ErrNotFound` for
the requested target still returns an error. The test removes one layer,
reopens the store, deletes the manifest, and checks that everything and all
tags are gone; a second delete of the missing target is still `ErrNotFound`.

## 5. The order of two checks

([#1993](https://github.com/oras-project/oras-go/issues/1993),
[PR #2005](https://github.com/oras-project/oras-go/pull/2005)). `fetchAt`
checked `offset == 0` before `offset == target.Size`. For a zero-length blob
at offset 0, both are true, and the first branch sent an HTTP GET instead of
returning the empty reader that the `FetchAt` contract requires when the
offset equals the size.

The range and digest checks now come first, then `offset == target.Size`
returns the empty reader, then `offset == 0` takes the normal fetch path.
The new subtest uses the existing request-counting server; unpatched it
fails with `sha256:e3b0c442…: not found` after the unexpected request.

## 6. An error attributed to the wrong side

([#1997](https://github.com/oras-project/oras-go/issues/1997),
[PR #2007](https://github.com/oras-project/oras-go/pull/2007)). When a mount
is declined, the fallback runs `PreCopy` and `src.Fetch` inside `getContent`.
A source fetch failure or a `PreCopy` error came back through the mounter and
was wrapped as a destination `"Mount"` `CopyError`, even though the failure
was on the source or in the callback. An upload failure after the declined
mount had the same `"Mount"` label.

`mountOrCopyNode` now records the error from `getContent`: a `PreCopy` error
is returned as the callback's own error, a source fetch failure becomes a
source `"Fetch"` `CopyError`, and a failure after the content was obtained
becomes a destination `"Push"` error. Real mount errors stay `"Mount"`. The
test update touched three existing tests as well as adding a source-failure
test: one expected `"Mount"` where `"Push"` is correct, one only checked
`errors.Is` and accepted the wrapper, and one asserted `Op: "Mount"` /
`Origin: destination` where `Fetch` / source is correct.

## What the seven have in common

Every fix is small; the tests are the bigger half. That is not a coincidence.
A unit test can only assert a boundary you have named:

- the same registry name is used to validate and to store;
- a tier's main file and its drop-ins belong together;
- the lock belongs to the snapshot, not to caller code;
- a dangling node that is absent is a successful deletion, while the target
  being absent is an error;
- the end-of-content check comes before the start-of-content check;
- an error keeps the side it came from.

The reports are the work of `thisis-manan` and `TanvirTian`; the fixes and
their tests are in the seven PRs linked above. Two have merged
([#2001](https://github.com/oras-project/oras-go/pull/2001) and [#2007](https://github.com/oras-project/oras-go/pull/2007));
the other five remain open and awaiting review.
