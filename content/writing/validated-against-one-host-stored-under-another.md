---
title: Validated against one host, stored under another
date: 2026-12-28
summary: oras login DOCKER.IO with a wrong password could replace a valid Docker Hub credential. The validation went to DOCKER.IO, which redirects to a page that answers 200 without asking for a password; the
source: https://github.com/sushant-me/writeups/blob/main/2026-12-28-validated-against-one-host-stored-under-another.md
---

`oras login DOCKER.IO` with a wrong password could replace a valid Docker Hub
credential. The validation went to `DOCKER.IO`, which redirects to a page that
answers `200` without asking for a password; the credential was then stored
under the Docker Hub key for `docker.io`. The fix is in
[`oras-project/oras-go#2004`](https://github.com/oras-project/oras-go/pull/2004).

## What the report showed

[Issue #1995](https://github.com/oras-project/oras-go/issues/1995) is a
follow-up to #1928, which made credential *matching* case-insensitive. The
report is against live Docker Hub on `main` at `99e127e`:

1. Store a valid credential under `https://index.docker.io/v1/`.
2. Call `remote.Login` for `DOCKER.IO` with a wrong password.

`Login` returns `nil` and the valid credential is replaced. The control, the
same call with `docker.io`, returns `401` and leaves the store unchanged.

The cause is that two methods on the same `Reference` disagree for an
upper-case host:

- `Host()` maps only the exact string `docker.io` to `registry-1.docker.io`,
  so for `DOCKER.IO` it returns `DOCKER.IO`;
- `Resource()` lower-cases the registry, so `ServerAddressFromResource`
  returns `https://index.docker.io/v1/`.

`Login` validated with `Ping`, which dials `Reference.Host()`, and stored under
the key from `Reference.Resource()`:

```go
resource := reg.Reference.Resource()
serverAddress, err := ServerAddressFromResource(resource)
...
regClone := *reg
...
authClient.CredentialFunc = credentials.StaticCredentialFunc(reg.Reference.Registry, cred)
if err := regClone.Ping(ctx); err != nil {
    return fmt.Errorf("failed to validate the credentials for %s: %w", resource, err)
}
if err := store.Put(ctx, serverAddress, cred); err != nil { ... }
```

That made `https://DOCKER.IO/v2/` the validation target. The report says the
upper-case host redirects to `www.docker.com`, which returns `200` without a
login challenge;
`Ping` treats `200` as success. The valid credential was then overwritten
under the Docker Hub key. `remote.NewRegistry("DOCKER.IO")` keeps the
upper-case host; parsed artifact references already lower-case the registry,
so this is reached when a caller builds the registry name directly.

The earlier case-insensitivity work fixed the matching side. The login path
still had two different identities: the name used to check the password and
the key used to save it. A fix that makes one side case-insensitive does not
make the other side agree.

## The fix

`Login` now validates against the same normalized registry it stores for:

```go
regClone := *reg
// Validate against the same normalized registry the credential is stored
// for. Host names are case-insensitive...
regClone.Reference.Registry = resource.Registry
...
authClient.CredentialFunc = credentials.StaticCredentialFunc(regClone.Reference.Registry, cred)
```

With `resource.Registry` equal to `docker.io`, `regClone.Reference.Host()`
returns `registry-1.docker.io`, so the ping challenges the password at the real
Docker Hub endpoint. The credential function and the store key also use the
lower-case identity. `Reference.Host()` itself is unchanged — the issue notes
that `TestReference_Host_Forms` pins its behaviour for `DOCKER.IO` — and
changing it is a separate decision.

## A test that models both endpoints

I did not log in to Docker Hub with credentials for this. The issue's live
reproduction is what identified the bug; the regression test models the two
endpoints that made it possible. A fake `http.RoundTripper` does the following:

- `DOCKER.IO` returns `200` without a challenge, as the misdirected host does;
- `registry-1.docker.io` checks Basic auth and returns `401` for a wrong
  password;
- the store already holds a valid credential under
  `https://index.docker.io/v1/`.

`TestLogin_upperCaseDockerHub` then calls `Login` with a wrong password. On
unpatched code it returns `nil` and overwrites the saved credential:

```text
--- FAIL: TestLogin_upperCaseDockerHub
    auth_test.go:196: Login() with a wrong password succeeded against DOCKER.IO, want a validation error
```

With the fix the same call returns an error and the existing credential is
still in the store. The test checks both the validation error and that the stored credential is
unchanged.

`go test -run TestLogin -race ./registry/remote/`, the full `go test ./...`
with a writable `$HOME`, `go vet ./registry/remote/` and `gofmt` pass. ORAS Go
CI and DCO are green on the PR, which is open and awaiting review.

## What is fixed and what is not

The overwrite path is closed for `Login`: validation and storage now use the
same normalized name. Two things are deliberately outside this change:

- **`Host()` still does not case-fold Docker Hub.** Callers that construct a
  registry directly with `DOCKER.IO` and call other methods still take the
  upper-case host path; that is a wider change than `Login`.
- **`Ping` still trusts any `200`.** A hostile or misrouted host that answers
  `200` without a challenge satisfies it. That is the reason `DOCKER.IO`
  passed here, and it is not addressed by normalizing the host name.

The part worth keeping is the question: **which name did the check use, and
which name will the result be stored under?** When those two are computed by
different methods with different rules, a case change is enough to make a
password check happen somewhere else.
