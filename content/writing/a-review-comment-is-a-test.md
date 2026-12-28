---
title: A review comment is a test
date: 2026-12-28
summary: Six pull requests on this account were reworked this week from review comments that had been waiting — some for days, a couple for weeks. In each, the reviewer or reporter gave either a failing input
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-a-review-comment-is-a-test.md
---

Six pull requests on this account were reworked this week from review comments
that had been waiting — some for days, a couple for weeks. (Three more
`concord-mcp` PRs, #483, #485 and #486, were reworked in the same pass, and #482
was closed in favour of #464.) In each, the reviewer or reporter gave either a
failing input or a design constraint that the code — or worse, a new test — had
assumed away. Those comments are the most useful kind of review: they turn a
disagreement into something that can fail in CI. What follows is what each one
changed, and what I should have tested the first time.

## 1. A second pass that changes the value

`normalizePath` in [`concord-mcp#480`](https://github.com/Get-Concord-AI/concord-mcp/pull/480)
was meant to make declared file paths compare equal: collapse `//`, drop `./`,
strip a trailing slash. My first fix trimmed once at the end. The reviewer
gave two inputs where that is not enough:

- `src/ /` normalises to `src/`, and then to `src`;
- `./ ./x` normalises to `./x`, and then to `x`.

Trimming can expose another `./` or `/` after the strip steps have already run,
so the "already normalised" claim was false. The fix repeats the steps until
the value stops changing; both inputs and an explicit assertion are in the
test, and `test/domain/overlap.test.ts` passes 57 tests.

The property was never about those two strings; it was **idempotence**:
`normalize(normalize(x)) == normalize(x)`. I had tested that some paths compare
equal, not that the function is a fixed point. A reviewer who supplies the
counterexample is doing the property-testing you skipped.

## 2. The host that begins with a dot

[`concord-mcp#481`](https://github.com/Get-Concord-AI/concord-mcp/pull/481)
guards against returning a project key that looks like a filesystem path, so a
remote is never "normalised" into something the function's own guard rejects.
My fix handled a host of exactly `.`. The reviewer noted that every other
dot-prefixed host still produced a key refused on the second pass:
`https://.example.com/org/repo` → `.example.com/org/repo` → `null`, and
`git@.foo:org/repo` → `.foo/org/repo` → `null`. `host.startsWith('.')` covers
the class; the test now includes those two and `..example.com`.

A condition on one value where the rule is on a set is the same miss as #1:
one example was checked, the boundary was not.

## 3. Where the guard belongs

[`google/adk-go#1606`](https://github.com/google/adk-go/pull/1606) is about an
MCP server advertising a tool name the framework dispatches itself —
`adk_request_confirmation`, `adk_request_credential`, `adk_request_input`,
`transfer_to_agent`, `set_model_response`. My second attempt patched
`toolPreprocess` to let the framework's registration win, and withheld only
the three names the framework never registers.

The reviewer (wolo-lab) asked for a different layering: **withhold all five
names in the MCP toolset and drop the `toolPreprocess` change**, matching
adk-python. The reason is specific: three dispatch maps on main are built from
`f.Tools` — the live loop, confirmation resume and auth resume — and that list
holds the server's tool, never the framework's own. Under my version, an agent
with a sub-agent whose MCP server lists `transfer_to_agent` would hand the
model's transfer call, arguments included, to the server's tool in `RunLive`;
and the same on approval of a `BeforeToolCall`. Dropping `set_model_response` on
an agent with no output schema is the cost of withholding at the toolset, and
it is the trade-off adk-python already makes.

Two more things came out of that round: the reserved set must be checked
against **the name the model will see**, i.e. after `ToolNamePrefix` (prefix
`adk` plus a server tool `request_input` reaches the model as
`adk_request_input`; prefix `x` exposes `adk_request_input` as
`x_adk_request_input` and keeps it); and the comment and PR description had to
stop claiming a mechanism that no longer existed. The reworked PR withholds the
five names after the prefix, keeps `finish_task`/`task_completed` and the
built-in names accepted, and drops `toolPreprocess` entirely. It was approved
later the same day: *"Looks good, thank you!"*

The earlier round had already established the other half — a withheld name
costs the server that one tool and not the run. The layering change kept that.

## 4. A test that would have protected the bug

The sharpest review was on
[`trailofbits/it-depends#272`](https://github.com/trailofbits/it-depends/pull/272),
a test-coverage PR for the Docker helper. One new run test asserted that an
environment value containing a quote arrives as `'A=va\"lue'` — matching the
implementation, which inserted a backslash. The reviewer:

> With an argument list and no shell, quotes are passed literally; inserting a
> backslash changes the value received by the container. The bug predates this
> PR, but the new assertion would allow that bug to remain.

That is a test that makes the code worse: the kind that turns a fix into a
"behaviour change" later. The suggested change was two lines — pass
`f"{k}={v}"` without escaping, expect `A=va"lue` — and both had to land
together, because changing only the test fails against the current code. A
test that encodes the current output is not evidence that the output is right.

The rebase also had to catch up with the module's refactor (`run_command`,
`Task`/`CommandCapture`, `exists` via `images.get`); the duplicate `exists` and
connection-selection tests were dropped because `test_docker_image_lookup.py`
and `test_docker_connection.py` now cover them on main. Full suite: 630 passed,
16 skipped; `docker.py` coverage 35% → 99%.

## 5. The value an error may not contain

[`open-telemetry/opentelemetry-go#9231`](https://github.com/open-telemetry/opentelemetry-go/pull/9231)
had been approved by two maintainers weeks ago but conflicts had accumulated.
Rebasing it brought two checks that did not exist when it was opened. The
first is `config_redaction_test.go`: an environment error must name the
variable and the category, and must **not** contain the sentinel value. The
diagnostic quoted the invalid insecure value. It now reads

```
invalid value for OTEL_EXPORTER_OTLP_LOGS_INSECURE: invalid boolean, using false
```

and the exact-message assertions were updated to match. The second was the
changelog policy: `verify_released_changelog.sh` failed because the rebase had
left the entry in the now-released 1.48.0 section; it moved to `[Unreleased]`.
The module tests pass, including the redaction test.

A rebase is not a no-op: it asks whether the change still belongs where it was
written, under rules added since.

## 6. Two loops a field report found

Not a review comment but a user report on
[`trailofbits/skills#350`](https://github.com/trailofbits/skills/pull/350):
on v1.0.5 a session **genuinely using** `fp-check` hit about 100 `Stop` hook
blocks. My PR had fixed the decision order for sessions where fp-check was
never invoked; the reporter had stopped the same loops on v1.0.3 with two
cases the order did not cover:

- the only gap is a phase dispatched to a background subagent that is still
  running — allow the stop, do not re-scan or re-dispatch, check again on the
  next stop;
- the transcript already states a final TRUE POSITIVE/FALSE POSITIVE verdict
  for every bug, with the substance of impact, adversarial and gate evaluation
  behind it — treat fp-check as done, even if the agent has moved on to a
  report writer.

Both are now cases in the ordered decision list (after the not-an-fp-check
case, before the blocking rule). `make validate` and its 113-assertion
self-test pass. The PR also closes the second half of the report's point: the
`*` matcher's cost is flagged in the description as a maintainer decision, not
silently fixed.

## What the six had in common

Four comments named an input or an assertion; one named a layer; one named a
cost. In every case the durable fix was to encode the comment as a test that
fails before the change — the two `concord-mcp` inputs, the prefix cases, the
`A=va"lue` expectation, the redaction message — or as a test that keeps a
behaviour accepted (`finish_task`, `task_completed` are still allowed for a
server).

I did the same as a reviewer on
[`StaysUp/agentbus#331`](https://github.com/StaysUp/agentbus/pull/331): read the
three grace-period commits added after my earlier approval, ran the `queue` and
`jobs` suites (and the new queue tests under `-race -tags integration`), and
approved again with what I had and had not verified written down. The full
`queue` race suite hit my machine's 10-minute timeout; that is in the review,
not hidden.

The rule I keep relearning: a green test suite says the code does what the
tests say, and the tests were written by the same person who wrote the code. A
reviewer's failing input is the second opinion — write it down before changing
the code, and the next version cannot lose it.
