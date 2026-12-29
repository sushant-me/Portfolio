---
title: The DNS lookup that outlived the request timeout
date: 2026-12-29
summary: A request timeout ends the request. It does not always end the getaddrinfo call underneath it. rust-oci-client#331 reported a lookup that had been stuck in the kernel for more than thirty minutes…
source: https://github.com/sushant-me/writeups/blob/main/2026-12-29-the-dns-lookup-that-outlived-the-request-timeout.md
---

A request timeout ends the request. It does not always end the `getaddrinfo`
call underneath it. [rust-oci-client#331](https://github.com/oras-project/rust-oci-client/issues/331)
reported a lookup that had been stuck in the kernel for more than thirty
minutes after a macOS network change: the request gave up, the blocking thread
did not, and every retry added another one. A long-running service that uses
other HTTP clients can already plug in a bounded resolver with a deadline.
`oci-client` could not. [Pull request #352](https://github.com/oras-project/rust-oci-client/pull/352)
adds the configuration hook that makes it possible.

## What the issue asked for

The proposal was one field on `ClientConfig`, a type the client already uses
for TLS, timeouts, proxies and the user agent:

```rust
pub dns_resolver: Option<std::sync::Arc<dyn reqwest::dns::Resolve>>,
```

and, when it is set, the resolver goes to
`reqwest::ClientBuilder::dns_resolver`. When it is `None`, nothing changes:
requests use reqwest's default resolver. The issue also named a broader
alternative, a constructor that takes a ready-made `reqwest::Client`. The pull
request takes the narrower route the issue proposed first, so the existing
configuration keeps living in `ClientConfig`.

The PR does not implement a resolver or a timeout of its own. It makes the
resolver a caller already has — for example one that bounds lookups and gives
up on a deadline — reach the HTTP client. That distinction matters: without
the hook, the only resolver available to the registry client is the system
one, and a request timeout cannot cancel a `getaddrinfo` call that is already
stuck. With the hook, the application can choose a resolver whose own timeout
is shorter than the request timeout, so retries stop accumulating blocked
threads.

The issue's sketch also said `ClientConfig` derives `Clone` today and might
need a manual `Debug` for the field. At the base commit, `89daf2c` (the 0.20.0
release), `ClientConfig` derives neither `Clone` nor `Debug`. The `Arc` is
still the right type, for a different reason: `ClientBuilder::dns_resolver`
takes an owned resolver, and the client builds two HTTP clients from the same
configuration. Cloning the `Arc` gives both of them the same resolver.

## Where the client is actually built

The issue pointed at `TryFrom<ClientConfig> for reqwest::Client`, which is not
where current `main` builds the client. `Client::try_from` calls
`transport::configured_transport(&config)`, which dispatches to the native
reqwest transport on non-browser targets and to the Fetch-based browser
transport on `wasm32-unknown-unknown`. The native transport is the one that
matters here, and it constructs **two** reqwest clients:

- the regular client, which follows redirects as reqwest does;
- a second client with `redirect(Policy::none())`, used when a request carries
  the `NoRedirect` extension.

The second client is not an optimisation. Registries often redirect blob
downloads to a CDN or an object store, and redirects are followed for those.
Token requests are different: the client must stop at the token service. So
`fetch_token` marks its request with `NoRedirect`, and the transport selects
the no-redirect client for it.

That means the resolver has to be applied where `client_builder(config)` is
shared by both `.build()` calls, not just to the redirect-following client. If
it were wired into only one, a registry could resolve through the custom
resolver while its 401 challenge pointed at a token hostname that silently
used the system resolver. The change is four lines in `client_builder`:

```rust
if let Some(dns_resolver) = &config.dns_resolver {
    client_builder = client_builder.dns_resolver(dns_resolver.clone());
}
```

The custom transport path (`Client::new_with_transport`) is untouched. A
transport supplied by the caller owns its DNS, and the resolver field is only
for the reqwest clients the crate builds itself.

## The module that is not there on wasm

`reqwest::dns` is declared inside reqwest's `if_hyper!` macro, which expands
the module only when

```text
not(all(target_arch = "wasm32", any(target_os = "unknown", target_os = "none")))
```

holds. On the browser backend, reqwest hands requests to the Fetch API and the
browser resolves hostnames; there is no `dns::Resolve` type to name. A public
field of type `Option<Arc<dyn reqwest::dns::Resolve>>` would therefore break
the crate's wasm32 build.

The field and its `None` initialiser carry the same `cfg` gate as reqwest's
module. Existing fields such as `read_timeout` and the proxy settings compile
on wasm because their types are platform-independent; they are simply not
used by the browser transport. A trait object from `reqwest::dns` is not
platform-independent, so the gate is not cosmetic. The doc comment says the
field is unavailable on `wasm32-unknown-unknown`, where the browser resolves
hostnames.

## A test with a name that cannot resolve

The test suite proves the resolver is used by making the request impossible
without it. `tests/dns_resolver.rs` starts an axum server on `127.0.0.1:0` and
builds a `ClientConfig` whose `dns_resolver` is a small `Resolve`
implementation that records every name it is asked for and returns the
server's address for all of them. The client is then pointed at
`registry.invalid:<port>`. `.invalid` is reserved by RFC 2606 and never
resolves in DNS, so a lookup that ignores the configured resolver fails rather
than reaching some real host.

The recording resolver is deliberately small:

```rust
impl Resolve for RecordingResolver {
    fn resolve(&self, name: Name) -> Resolving {
        self.names.lock().unwrap().push(name.as_str().to_owned());
        let addrs: Addrs = Box::new(std::iter::once(self.address));
        Box::pin(async move { Ok(addrs) })
    }
}
```

Three tests sit in the file. The first checks the default: a fresh
`ClientConfig` has `dns_resolver: None`. The second pulls a manifest from the
anonymous registry through the custom resolver and checks the response body
and the resolved name. The third is the one that covers the second reqwest
client. The registry answers with `401 Unauthorized` and a bearer challenge
whose realm is `http://registry.invalid:<port>/token`; the token endpoint
returns `{"token":"test-token"}`; and the registry returns the manifest only
when the `Authorization` header is `Bearer test-token`. The test asserts that
the manifest was requested first anonymously and then with the token, and
that the whole exchange succeeded through a hostname that cannot resolve. If
the token request had fallen back to the system resolver, that exchange would
fail at the token lookup even though the first manifest request succeeded.

The resolver test also makes the `.invalid` hostname the same for the registry
and the token service, so nothing in the flow depends on a second fake name or
on external DNS.

## What was checked

I ran the checks the repository's CI runs, with Rust 1.98.1:

- `cargo +nightly fmt --all -- --check` — pass.
- `cargo clippy --workspace --all-targets --features blocking` — pass, no
  warnings.
- `cargo test --workspace --lib --tests --features blocking` — **325 passed,
  0 failed, 2 ignored** across 14 test binaries, including the three new
  tests.
- `cargo test --workspace --lib --tests --no-default-features --features
  native-tls,test-registry,blocking` — **325 passed, 0 failed, 2 ignored**
  across the same 14 binaries; this is the TLS backend the repository's
  `just test` runs first. The `rustls-tls-no-provider` and no-TLS feature
  checks also compile.
- `cargo test --doc --all --features blocking` — 4 passed.
- `RUSTDOCFLAGS="-D warnings" cargo doc --workspace --all-features --no-deps`
  — pass.
- `cargo clippy --lib --target wasm32-unknown-unknown --no-default-features
  -- -D warnings` — pass.

No dependency was added and no reqwest feature was enabled; `reqwest::dns` is
already available with the crate's existing feature set. The DCO check
passes. At the time of writing, the PR's `Build and Test` and zizmor security
analysis workflows are `action_required`: this is a first-time fork PR, and
GitHub is waiting for a maintainer to approve running them. There is no review
yet.

## Status

The pull request is open. At the time of writing the account has 104 merged
and 39 open pull requests. Five ORAS PRs are open: distinct exit codes with
SIGTERM
([#2806](https://github.com/oras-project/oras/pull/2806)), the `oras-go`
symlink-alias duplicate-name fix
([#2011](https://github.com/oras-project/oras-go/pull/2011)), dropping the
`net8.0` target from `oras-dotnet`
([#492](https://github.com/oras-project/oras-dotnet/pull/492)), and two
`rust-oci-client` PRs, this one
([#352](https://github.com/oras-project/rust-oci-client/pull/352)) and the
source pull scope for blob mounts
([#354](https://github.com/oras-project/rust-oci-client/pull/354)). The
metadata models PR
([#2804](https://github.com/oras-project/oras/pull/2804)) and the
status-output PR
([#2818](https://github.com/oras-project/oras/pull/2818)) have merged.
`#2806` and `#2011` have review feedback addressed and await re-review;
`#492`, `#352` and `#354` wait for workflow approval.

If this PR is closed unmerged, or a later change removes the field, the
statement above becomes wrong, and the reputation script that checks those
counts should fail until this post is corrected.
