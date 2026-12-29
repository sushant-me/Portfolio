---
title: Four ORAS backports, and the v2 difference a reviewer caught
date: 2026-12-28
summary: Four oras-go fixes from main were backported to v2, and a review comment caught a v2 difference that main's tests could not see.
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-four-oras-backports-and-the-v2-difference-a-reviewer-caught.md
---

Four `oras-go` fixes from `main` were backported to `v2`, and a review comment
caught a v2 difference that `main`'s tests could not see.

The seven fixes covered in
[Seven bugs in oras-go, and the boundaries they crossed](2026-12-28-seven-bugs-in-oras-go-and-the-boundaries-they-crossed.md)
merged on `main`. Users on the `v2` branch — including `v2.7.1` — do not get them
from a merge on `main`. The project opened five backport issues; I took four:
a `Tags` callback deadlock ([#2013](https://github.com/oras-project/oras-go/issues/2013),
[PR #2017](https://github.com/oras-project/oras-go/pull/2017)), root tagging after
a skipped `PreCopy` ([#2016](https://github.com/oras-project/oras-go/issues/2016),
[PR #2018](https://github.com/oras-project/oras-go/pull/2018)), two `Delete`/AutoGC
partial-delete fixes ([#2014](https://github.com/oras-project/oras-go/issues/2014),
[PR #2019](https://github.com/oras-project/oras-go/pull/2019)), and the GC
referrer-reachability fix ([#2012](https://github.com/oras-project/oras-go/issues/2012),
[PR #2020](https://github.com/oras-project/oras-go/pull/2020)). The fifth, Docker
Hub credentials in a memory store, was left with the author of the original fix.

All four are merged: #2017, #2018, #2019 and #2020 merged on 28 December.
The most useful part of the exercise was that a backport is not a cherry-pick.
On `v2`, a reviewer caught a missing prerequisite that was invisible on `main`.

## The four ports

### 1. `Tags` held the read lock across the callback

On `v2`, `Store.Tags` held `s.sync.RLock()` while running the caller's callback:

```go
func (s *Store) Tags(ctx context.Context, last string, fn func(tags []string) error) error {
	s.sync.RLock()
	defer s.sync.RUnlock()

	return listTags(s.tagResolver, last, fn)
}
```

`Delete` and `GC` take the write lock. Calling either from the callback waited on
a lock held by the goroutine already inside the callback. The fix collects the
sorted tags under the read lock, releases it, and only then calls `fn`. It splits
`listTags` into `tagList` and `listTags` so `ReadOnlyStore.Tags` shares the
collecting logic; `v2` keeps iterating `tagResolver.Map()` rather than main's
`All()`.

`TestStore_Tags_callbackCanDelete` calls both `Delete` and `GC` inside the
callback. Unpatched, it fails after five seconds with
`Store.Tags() deadlocked while its callback called Delete and GC`. The reviewer
also checked the neighbouring case on `v2` — calling `Resolve` while another
goroutine waits in `Delete` — which also hangs before the change and completes
after it.

### 2. Root tagging when `PreCopy` returns `SkipNode`

`oras.Copy` tags the root in two different places depending on the destination:
inside `prepareCopy` for a `registry.ReferencePusher` target, and in `PostCopy`
for a plain target. If `PreCopy` handles the root itself, pushes it, and returns
`SkipNode`, neither place runs: the root exists in the destination but its
reference does not.

The `v2` fix is applied in both branches:

- a `ReferencePusher` whose `PreCopy` returns `SkipNode` for the root is pushed
  with `copyCachedNodeWithReference`;
- a plain target tags the root when `PreCopy` returns `SkipNode` for it.

The regression test covers both target types through a table, and fails with
`dst.Resolve("dst") error = dst: not found` before the change.

Then the review comment landed. `v2`'s `copyNode` still had:

```go
if err := opts.PreCopy(ctx, desc); err != nil {
	if err == SkipNode {
		return nil
	}
	return err
}
```

That is the pre-[#1873](https://github.com/oras-project/oras-go/pull/1873) code;
#1873 was never backported. With a wrapped `SkipNode`, the new tagging code sees
`errors.Is(err, SkipNode)`, tags the root, and then `copyNode` treats the same
error as a failure, so the copy reports an error after changing the destination
tag. The fix was to use `errors.Is` there too, add #1873's wrapped-`SkipNode`
subtest to `TestCopyGraph_WithOptions`, and extend the root-tagging test to run
both plain and wrapped `SkipNode` against both target types. The wrapped
non-root test fails with `CopyGraph() error = blob handled by caller: skip node`
on unpatched code.

### 3. `Delete` with AutoGC stopped partway

This PR ports two mainline fixes that change the same loop:

- **#2006 — a dangling blob is already missing.** If a blob of the deleted
  manifest was removed from disk, `storage.Delete` returned `ErrNotFound`; the
  manifest had already been removed from the graph, so the rest of the dangling
  queue was left behind and a retry could not find the target either. The v2 port
  returns the dangling nodes even when `storage.Delete` fails, and treats
  `ErrNotFound` for a dangling node as already deleted. `ErrNotFound` for the
  requested target remains an error.
- **#1899 — a node is queued twice.** A referrer of the target that is also left
  dangling by another deleted referrer appeared both as a referrer and as a
  dangling node. The second attempt failed with `ErrNotFound`. The v2 port keeps
  a set of digests already removed in the same call and skips duplicates.

`TestStore_Delete_MissingDanglingBlob` fails unpatched with
`Store.Delete() error = ... application/vnd.oci.image.layer.v1.tar: not found`,
and `TestStore_DeleteWithAutoGCReferrerQueuedTwice` fails with `... not found`
on the duplicated referrer. Both pass with the fixes.

### 4. GC order depended on a Go map

`gcIndex` checked each untagged referrer once, in `refMap` iteration order,
against the graph built so far. If an untagged index is a referrer of a tagged
image and lists an `sbom`, and a `signature` refers to that `sbom`, the signature
can survive or be deleted depending on which referrer the map yields first. The
subject chain of the signature does not reach the graph until the index that
holds the `sbom` has been kept.

The backport keeps each unreached referrer with its subject chain and re-checks
the remaining ones until a pass adds nothing. A missing manifest in a chain is
tolerated; `v2` has no `oci.Verify`, so the `Verify` half of mainline #1964 does
not apply.

`TestStore_GCReferrerOfContentHeldByReferrer` repeats the layout 20 times to hit
the map orders. On unpatched v2 it fails with
`after GC, blob 6 exists = false, want true`; with the fix, the reachable content
from the image through the referrer indexes is kept and an untagged manifest with
its own referrer is removed. After Codecov flagged the patch, I also added tests
for a missing subject chain, an existing subject that is not valid manifest JSON,
and a referrer index whose child manifest is corrupt. (A corrupt manifest has to
be planted on disk because `Push` validates manifest JSON.) The last test also
covers `keepReferrer`'s error return after a successful subject lookup.

## The v2 difference

The backports were not mechanically identical, and the repeated differences had
the same shape: **code that was correct on `main` because of an earlier mainline
change was still old on `v2`.**

| area | mainline dependency | v2 difference |
|---|---|---|
| `Tags` | `resolver.All()` | `v2` still uses `resolver.Map()` |
| `PreCopy` | #1873 switched `copyNode` to `errors.Is` | `v2` still had `err == SkipNode` |
| `Delete` | #2006 and #1899 touch the same loop | both had to be ported together |
| GC | `Verify` shares the reachability rule | `v2` has no `Verify`; only the GC loop applies |

The second row is the one a test on `main` could not reveal: `main` had no `==`
left to fix. The review comment supplied the missing input.

## What is fixed and what is not

At the time of writing, all four backports (#2017, #2018, #2019 and #2020) are
merged into `v2`. Each PR passed 11 checks (DCO included), and `go test -race`
on the touched package, the full `go test ./...` (26 packages), `go vet ./...`
and `gofmt` pass. Merged into the `v2` branch is not the same as shipped in a
tagged release, so I am not claiming a `v2.7.x` release contains them yet.

Two things are deliberately outside this set:

- **#2015, Docker Hub credentials in a memory store**, belongs to the author of
  the original fix, who offered to port it; it is not part of these four PRs.
- **`v2` still has no `oci.Verify`**, so #2020 ports only the GC rule. The
  missing-subject tolerance from #1964 is included; the `Verify` report semantics
  are not.

The rule I am keeping from this round is to read the *callers and comparisons*
around a backport, not just the lines the original PR changed. One `==` that was
already replaced on `main` was enough to turn a tag update into a failed copy.

## Verification notes

- Code: [oras-go `fix/oci-gc-referrer-v2`](https://github.com/oras-project/oras-go/tree/fix/oci-gc-referrer-v2),
  plus the branches for [#2017](https://github.com/oras-project/oras-go/pull/2017),
  [#2018](https://github.com/oras-project/oras-go/pull/2018) and
  [#2019](https://github.com/oras-project/oras-go/pull/2019).
- Tests added: `TestStore_Tags_callbackCanDelete`,
  `TestCopy_PreCopySkipNode_TagsRoot` (two target types × plain/wrapped
  `SkipNode`), `TestCopyGraph_WithOptions/SkipNode_wrapped`,
  `TestStore_Delete_MissingDanglingBlob`,
  `TestStore_DeleteWithAutoGCReferrerQueuedTwice`,
  `TestStore_GCReferrerOfContentHeldByReferrer`,
  `TestStore_GCReferrerWithMissingSubject`,
  `TestStore_GCReferrerWithInvalidSubject`,
  `TestStore_GCReferrerWithInvalidChild`.
- #2020's latest Codecov report puts patch coverage at **93.94%** with two lines
  missing, both error returns that are also uncovered on `main`. The initial
  Codecov report was 88.57% with four lines missing; the new tests and a shared
  `keepReferrer` helper closed that gap.
- At the time of writing the account has 104 merged and 39 open pull requests;
  all four backports (#2017, #2018, #2019 and #2020) are merged, and the open
  ORAS PRs are the #2806 exit-code PR, the #2011 symlink-alias fix, oras-dotnet #492, which drops net8.0, and rust-oci-client #352 and #354, which add a configurable DNS resolver and the source pull scope for blob mounts; the metadata-model (#2804) and status-output (#2818) PRs have since merged. The live
  counts stay at
  [sushantpoudel2028.com.np](https://sushantpoudel2028.com.np).
