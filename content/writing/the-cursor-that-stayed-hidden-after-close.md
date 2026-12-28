---
title: The cursor that stayed hidden after Close
date: 2026-12-28
summary: oras pull, push and cp hide the terminal cursor while the progress view draws, and restore it when the command finishes. About one run in a hundred left it hidden after exit. The cause was shutdown…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-the-cursor-that-stayed-hidden-after-close.md
---

`oras pull`, `push` and `cp` hide the terminal cursor while the progress view
draws, and restore it when the command finishes. About one run in a hundred
left it hidden after exit. The cause was shutdown ordering: the progress
manager signalled that rendering had stopped before the deferred call that
shows the cursor again. The fix is in
[`oras-project/oras#2796`](https://github.com/oras-project/oras/pull/2796).

## The report

[Issue #2770](https://github.com/oras-project/oras/issues/2770) describes the
symptom on a busy machine — roughly 1% of `cp`, `push` and `pull` runs in a
terminal leave the cursor hidden — and gives a reproduction that counts runs
where the show-cursor sequence never appears. A run is hidden if the pty
output lacks `[?25h`:

```sh
echo a > a.txt
oras push --oci-layout layout:v1 a.txt
seq 1000 | xargs -P 8 -I{} sh -c '
  script -qec "oras pull --oci-layout layout:v1 -o out{}" /dev/null |
  grep -q "\[?25h" || echo hidden'
```

The issue also names the cause: in the progress manager, `renderClosed` is
closed before the deferred `console.Restore()` runs, so the process can exit
in between. That is exactly what the code did:

```go
m.console.Save()
renderTicker := time.NewTicker(bufFlushDuration)
go func() {
    defer m.console.Restore()
    defer renderTicker.Stop()
    for {
        select {
        case <-m.renderDone:
            m.render()
            close(m.renderClosed)
            return
        case <-renderTicker.C:
            m.render()
        }
    }
}()
```

`Close()` waits on `renderClosed`:

```go
close(m.renderDone)
<-m.renderClosed
```

So the ordering is: close `renderClosed`, wake `Close`, return from the
goroutine, and only then run the deferred `Restore`. When the process is the
main command, the window between the wake-up and `Restore` can be the last
thing that happens. `Save()` hides the cursor; `Restore()` writes the
show-cursor sequence — if `Restore` never runs, the terminal keeps the cursor
hidden.

## The fix is the order of defers

The goroutine now declares its defers in the reverse of the order they must
run:

```go
defer close(m.renderClosed)
defer m.console.Restore()
defer renderTicker.Stop()
```

Defers execute in last-in-first-out order, so on return the ticker stops,
the cursor is restored, and only then is `renderClosed` closed to wake
`Close`. `Close` cannot return until the cursor has been restored. The hooks
and command code are unchanged; the change is in the shared progress manager
used by every command with a progress view.

## A test that holds the door open

The pty reproduction is a statistical detector: about one run in a hundred,
and only on a busy machine. A regression test that waits for a 1% race to
lose is not a regression test. The new test makes the ordering observable by
blocking inside `Restore()` and checking whether `Close()` can return while
it is blocked.

`restoreBlockingConsole` embeds the mock console and overrides `Restore`:

```go
func (c *restoreBlockingConsole) Restore() {
    close(c.entered)
    <-c.release
}
```

The test starts `m.Close()` in a goroutine, waits for `Restore` to be
entered, and asserts that `Close` has not returned after 200 ms. It then
releases `Restore` and checks that `Close` finishes. On unpatched code the
test fails immediately:

```text
Close returned before Restore finished
```

With the fix it passes, and the full package suite passes under `-race`.

## Measured on the reported reproduction

I built two binaries from the same tree: one from `main` at `a6549d9` and one
with the patch. I ran the issue's pty command for `oras pull`
against each, counting runs whose output lacked `[?25h`:

| binary | runs | hidden runs |
|---|---:|---:|
| unpatched `a6549d9` | 400 + 200 | 7 + 2 (9 / 600) |
| patched | 800 + 200 | 0 + 0 (0 / 1,000) |

The unpatched rate here was 1.5%, in the same range as the report. That is
consistent with the fix but not proof on its own: 1,000 clean runs cannot rule
out a rarer race. The blocking unit test is the proof of the ordering
property; the pty runs are the check that the property matters at the command
level.

All ORAS CI passes on the PR, including `build`, `test-windows`, `e2e-k8s`,
`lint`, DCO, licence and vulnerability checks; codecov reports every modified
and coverable line covered. The PR was merged on 28 December 2026.

## What this does and does not show

The fix is a shutdown-ordering guarantee: `Close` does not return until
`Restore` has completed. The test runs on the manager; every command that
shows progress in a TTY uses that manager. The pty measurement was on Linux, and
Windows terminal behaviour was not tested. It does not claim that a cursor
can never be left hidden for another reason — only that this race, the one
the issue identified, is closed.

The general shape is worth keeping: a `Close` that returns before the cleanup
it starts is finished is not a completed shutdown. A signal that says "I am
done" and a deferred action that runs after the signal are not the same
event, and the test that checks "did `Close` return?" cannot see the
difference. Here, making that deferred action happen before the signal was a
three-line change; making it observable took a console that blocks in the
middle of the thing being tested.
