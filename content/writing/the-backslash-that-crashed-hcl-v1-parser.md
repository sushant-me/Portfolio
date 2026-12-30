---
title: The backslash that crashed HCL v1's parser
date: 2026-12-30
summary: On 27 December 2026, two issues landed on hashicorp/hcl reporting that hcl.Parse, hcl.Decode and hcl.Unmarshal panicked on malformed strings. The inputs were tiny: {"\x, {"\0, {"a":"\400"},…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-30-the-backslash-that-crashed-hcl-v1-parser.md
---

On 27 December 2026, two issues landed on `hashicorp/hcl` reporting that
`hcl.Parse`, `hcl.Decode` and `hcl.Unmarshal` panicked on malformed strings.
The inputs were tiny: `{"\x`, `{"\0`, `{"a":"\400"}`, `{"\70000":1}`.

A search of the tracker for the panic messages turned up the same two bugs
filed years earlier: [#129](https://github.com/hashicorp/hcl/issues/129) in
June 2016 and [#194](https://github.com/hashicorp/hcl/issues/194) in April
2017. Both were still open. The new reports were not duplicates of nothing;
they were rediscoveries of panics the parser had carried for a decade.

[pull request #888](https://github.com/hashicorp/hcl/pull/888) fixes both
classes and a third panic a review pass found next to them. The older issues
stay open until it is merged.

## Two syntaxes, two scanners, one missing guard

HCL v1 is a configuration language with a native syntax and a JSON variant.
Even though HCL 2 is the main branch of the repository, v1 is still maintained
on `1.0.x-vault` because Vault uses it. Both syntaxes have a hand-written
scanner, and the two scanners were clearly written from the same source.

The first panic was in string escapes. In `json/scanner/scanner.go`, the
scanner reads escapes like `\x`, `\u` and octal `\000` by scanning a fixed
number of digits:

```go
func (s *Scanner) scanDigits(ch rune, base, n int) rune {
    for n > 0 && digitVal(ch) < base {
        ch = s.next()
        n--
    }
    if n > 0 {
        s.err("illegal char escape")
    }

    // we scanned all digits, put the last non digit char back
    s.unread()
    return ch
}
```

When the input ended immediately after the escape introducer, `s.next()`
returned EOF and the loop stopped, `s.err` recorded an illegal escape, and
then `s.unread()` tried to put back a rune that had never been read.
`bytes.Buffer.UnreadRune` refuses that, and `unread` turned the error into a
panic:

```text
panic: bytes.Buffer: UnreadRune: previous operation was not a successful ReadRune
```

The native scanner, `hcl/scanner/scanner.go`, already handled this. Its
`scanDigits` remembered the starting digit count, broke out on EOF, and only
unread when it had actually consumed a digit and the last read was not EOF.
It even had a `TestNullChar` regression for `"\0`. The JSON scanner never got
the same change.

The fix ports that EOF handling to the JSON scanner. It also changes both
scanners' `unread` methods to report a scanner error instead of panicking when
there is nothing to put back, so the buffer's state cannot become a crash if a
future call site gets this wrong. `TestEscapeAtEOF` now scans the inputs from
the reports, asserts that scanning reaches EOF, and asserts that at least one
error was reported instead of a panic.

## The escape the scanner accepts but the decoder cannot unquote

The second panic is subtler, because parsing succeeds.

The scanners accept any three octal digits (`\000` through `\777`) and any
four or eight hexadecimal digits after `\u` and `\U`. The decoders do not use
the same rules. JSON string tokens are unquoted with Go's `strconv.Unquote`;
native HCL strings use the repository's own `hcl/strconv.Unquote`. Both reject
octal values above `\377`; Go's `strconv.Unquote`, used for JSON, also rejects
surrogate escapes such as `\uD800` and out-of-range `\U` values such as
`\UFFFFFFFF`.

So `hcl.Parse` would happily build an AST for `{"a":"\400"}`, and then
`hcl.Decode` would call `token.Value()` to turn the string token into a Go
string. `Token.Value()` looks like this:

```go
v, err := f(t.Text)
if err != nil {
    panic(fmt.Sprintf("unquote %s err: %s", t.Text, err))
}
return v
```

That panic is not a mistake at the call site. `Value()` is public and returns
`interface{}`; it has no way to return an error without changing its
signature, which would break Vault and every other v1 caller. The older
issue #129 shows the same panic on native input, `t"\400n"{}`, and the new
issue #883 shows it through JSON.

The fix puts the error boundary where a signature already allows one: the
decoder. A helper, `decodeTokenString`, unquotes a STRING token with the same
function `Value()` would use and returns an error instead of panicking.
`decodeInt`, `decodeMap`, `decodeString` and `decodeStruct` use it, and every
STRING key is validated before map or struct decoding starts. That last part
matters because `ast.ObjectList.Filter` also calls `Token.Value()` on keys;
validating only the key being looked up would leave the next key free to
panic.

The result is that `hcl.Decode` returns an error for `{"a":"\400"}`,
`{"\70000":1}`, `a = "\400"` and `t"\400n"{}` instead of crashing. Valid
octal, hex and Unicode escapes still decode as before. Parsing remains
permissive for strings that only fail at unquote time, and a malformed STRING
key is now reported even when the target struct would have ignored it. That
is a deliberate tightening: a bad escape is bad input, whether or not a field
happens to consume it.

## The third panic, found by review

The patch for the two reported classes was complete for those inputs, so I
asked for an independent review of the diff before opening the pull request.
The reviewer built a matrix of 43 malformed inputs across 17 decode targets
and three entry points, and ran it against both the old and new code. The old
code panicked in 673 of the 2,193 cases; the new code panicked in none. The
matrix also surfaced something the two issues had not.

`ast.ObjectList.Filter` strips the matched prefix from each item's keys. If an
item had exactly the matched key, it is left with no keys at all. The decoder's
`hcl:",key"` tag checked that the current item was non-nil and then read
`item.Keys[0]`, which is an index-out-of-range panic on a keyless item. A
duplicate object and scalar pair was enough:

```hcl
foo "bar" {}
foo = 1
```

The same happened with `{"foo":{"bar":{}},"foo":1}` and with the scalar
replaced by a malformed escape. The patch adds an empty-key-list check to the
existing `asked for 'key', impossible` error and a test that covers both
syntaxes. It also includes the decoder context in malformed-key errors and
hardenings for the native scanner's `unread` path.

This is the part of the process worth keeping. The reports described two
panics; the tests reproduced those two; the review found a third path that no
issue mentioned, in the same decoder code being changed.

## What the change does not do

The fix is deliberately scoped, and some panic-capable surfaces remain:

- `hcl/token.Token.Value()` still panics when called directly on a malformed
  STRING token, because its public signature cannot return an error.
- `ast.ObjectList.Filter` still calls `Value()` for keys, so a caller that
  invokes `Filter` directly on an AST with malformed keys can still panic.
  The decoder validates keys before every internal `Filter` call.
- A hand-built AST with a malformed HEREDOC token could still panic in
  `unindentHeredoc`. Parsed source cannot reach that: the scanner rejects
  malformed heredocs before decoding.
- `hcl.Parse` still accepts strings that only fail when unquoted; the error
  is returned by `Decode` and `Unmarshal`.

The full suite passes except three `hcl/printer` `TestFiles` failures that
also occur on the unmodified `1.0.x-vault` branch; they are duplicate-key
parse errors in printer fixtures and are not caused by this change. The race
tests pass. A 75-second fuzz run over `Decode` and `Unmarshal` (about 6.8
million executions) found no further panics.

The change is two commits on [PR #888](https://github.com/hashicorp/hcl/pull/888):
the escape panics, then the review follow-up. It is open and unmerged.

## What I took away

1. **A panic on malformed input is a parser bug**, even when the immediate API
   has no error return. Move the validation to the nearest boundary that can
   return one instead of changing a public signature.
2. **When a repository has two implementations of the same parser, diff them.**
   The native scanner had the EOF guard and its regression test; the JSON
   scanner had neither.
3. **Search the tracker by the panic text, not just the title.** The two fresh
   issues were duplicates of reports from 2016 and 2017 that had never been
   fixed.
4. **Prove the test on the pristine code and then ask for an independent
   review.** The tests did not reproduce the third panic because no issue
   mentioned it; the review did.
