---
title: The dot that turned a Vault route into a static file
date: 2026-12-30
summary: Vault's web UI is a single-page application. Refreshing a route such as /ui/vault/secrets-engines/secret/kv/appsettings.json/details/edit returns index.html, and the page relies on a CSP nonce to let
source: https://github.com/sushant-me/writeups/blob/main/2026-12-30-the-dot-that-turned-a-vault-route-into-a-file.md
---

Vault's web UI is a single-page application. Refreshing a route such as
`/ui/vault/secrets-engines/secret/kv/appsettings.json/details/edit` returns
`index.html`, and the page relies on a CSP nonce to let its styles run. A
secret named `appsettings.json` made the server serve that page without the
nonce meta tag. The check responsible was one line:

```go
hasExtension := strings.Contains(req.URL.Path, ".")
```

[issue #32265](https://github.com/hashicorp/vault/issues/32265) reports the
broken KV JSON editor: after a refresh the editor's styles are blocked by the
CSP, so its line numbers stack above the content and it becomes unusable.
[pull request #32268](https://github.com/hashicorp/vault/pull/32268) replaces
that path-text check with a question to the UI asset filesystem.

## What the nonce is doing

The UI is served by `http.FileServer` over an assets wrapper. A request for a
real asset returns the file; a missing path falls back to `index.html`, which
is how every client-side route works. Most responses need no rewriting. HTML
responses need one addition: the request-scoped CSP nonce has to appear as a
`<meta name="csp-nonce" content="...">` tag in the page head, because the
`Content-Security-Policy` header requires that nonce for inline styles.

`handleUI` wraps the response writer only when it believes the response is
HTML. If it wraps, it buffers the body, inserts the meta tag after `<head>`,
and flushes. If it does not, the response is passed through untouched. That is
a reasonable shape: static JavaScript, CSS, fonts and images should not be
buffered and scanned for `<head>`. The bug was in how it decided.

## Why the path check was wrong

`strings.Contains(path, ".")` is a guess about what the file server will do,
based on text the client controls. It matches the intended cases: `/ui/assets/app.js`,
`/ui/favicon.png`, `/robots.txt`. It also matches
`/vault/secrets-engines/.../kv/appsettings.json/details/edit`, where the dot is
inside a secret name rather than a file extension.

A URL path is not a file path. Dots are ordinary characters in identifiers,
version numbers, usernames and secret names, and SPA routes are arbitrary
sequences of them. The moment a UI route names a user-created object whose
name contains a dot, a path-text heuristic starts classifying the page as a
static file. In this case the path check skipped nonce injection, the CSP header
still demanded the nonce for styles, and the editor lost its styling.

That also explains why the symptom looks cosmetic but is not: the policy is
doing exactly what it was configured to do. The server failed to deliver the
one thing the policy requires.

## Ask the thing that serves the files

The fix passes the UI asset filesystem into `handleUI` and asks it, not the
path string, what would be served:

```go
file, err := (&UIAssetWrapper{FileSystem: assets}).Open(requestPath)
if err != nil {
    return true // missing paths fall back to index.html
}
info, _ := file.Stat()
if info.IsDir() {
    return true
}
switch strings.ToLower(path.Ext(info.Name())) {
case ".html", ".htm":
    return true
default:
    return false
}
```

It reuses `UIAssetWrapper` instead of reproducing its fallback, so a missing
path is judged by the file `FileServer` will actually serve: `index.html`.
Existing HTML assets also get the nonce; existing non-HTML assets are still
served without buffering. `/ui/`, the index fallback for a dotted SPA route,
and a stale fingerprinted asset that no longer exists all take the HTML path;
a real `.js` file and `/robots.txt` do not.

The request path is cleaned with `path.Clean` before the check, matching
`FileServer`'s own cleaning. The asset FS is the embedded UI filesystem, so the
extra `Open`/`Stat` is in-memory and only HTML responses are buffered. The
change is entirely in `http/handler.go`; the two registrations that used to
construct `assetFS()` separately now share it and pass it to `handleUI`.

## The test that had to fail for the right reason

The test uses `fstest.MapFS` with a real `http.FileServer` and
`UIAssetWrapper`, and drives actual requests through `handleUI` and
`StripPrefix("/ui/", ...)`. The table covers:

- the UI index at `/ui/`;
- the reported route, `.../appsettings.json/details/edit`;
- a dotted route ending in the secret name, `.../appsettings.json`;
- a static JavaScript asset;
- a missing fingerprinted asset falling back to `index.html`;
- a static HTML asset;
- `/robots.txt`.

The JavaScript fixture is `console.log('<head>')` on purpose. A test that put
plain JavaScript there would pass even if `isUIHTMLRoute` returned `true` for
every request: buffering the file and failing to find a `<head>` produces the
same bytes, and the test would have been asserting nothing about
classification. With a literal `<head>` in the body, a misclassification
injects the nonce meta tag into the JavaScript and the test fails.

An independent review caught exactly that gap in the first version of the
tests. It also suggested using `UIAssetWrapper` to follow the real fallback
instead of encoding that fallback a second time; both changes are in the PR.
The review noted one pre-existing issue this change does not touch:
`nonceResponseWriter` appends bytes after `FileServer` has set `Content-Length`
for an uncompressed response. That applies to every nonce-injected HTML page
and needs a separate fix.

## What I took away

The defect was not a missing sanitizer or a malformed header. It was a
classification error at a boundary: a string heuristic standing in for the
behaviour of another component. The security consequence came from the policy
being right — the CSP refused to let the page's styles run without the nonce —
and the server silently failing to provide it.

Two habits made the fix smaller. First, ask the component that owns the
decision: the asset filesystem knows what it will serve, and it has already
encoded the fallback. Second, make the negative test able to fail: a fixture
without `<head>` cannot distinguish "not buffered" from "buffered but no
marker found". The first version passed under the broken rule as well.

## Status

The pull request is open and has not been merged. It adds the handler change,
the request-level tests above, and a `changelog/32268.txt` release note. The
full `go test -tags=testonly ./http` package passes locally (`ok
github.com/hashicorp/vault/http 84.445s`), as do `go vet` and the targeted UI
tests. At the time of writing the account has 104 merged and 42 open pull
requests; both Vault PRs ([#32268](https://github.com/hashicorp/vault/pull/32268)
and the raft-autopilot stop deadlock fix
[#32269](https://github.com/hashicorp/vault/pull/32269)) are open, as is a
third fix returning errors instead of panicking on malformed HCL v1 input
([#888](https://github.com/hashicorp/hcl/pull/888)).

If this PR is closed unmerged, or a later change puts the path check back, the
statement above becomes wrong and the post should be corrected. That is the
same rule the rest of this writing follows.
