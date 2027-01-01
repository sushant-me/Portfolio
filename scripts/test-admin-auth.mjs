#!/usr/bin/env node
/**
 * Self-test for the media-admin session module.
 *
 * Cloudflare Pages loads functions as ES modules while this repository is not
 * type:module. Copy the exact source to a temporary .mjs file, import it, and
 * exercise issuance, verification, expiry, tampering, header auth and cookie
 * auth. No network, KV or production secret is used.
 */

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const dir = await mkdtemp(path.join(tmpdir(), "portfolio-admin-auth-"));
try {
  const source = await readFile(
    new URL("../functions/_lib/admin-auth.js", import.meta.url),
    "utf8"
  );
  const modulePath = path.join(dir, "admin-auth.mjs");
  await writeFile(modulePath, source);
  const auth = await import(pathToFileURL(modulePath).href);

  const env = { ADMIN_TOKEN: "test-admin-token-not-a-real-secret" };
  const now = Date.now();
  const session = await auth.createSessionToken(env, now);

  assert.match(session.token, /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const payload = await auth.verifySessionToken(env, session.token, now);
  assert.equal(payload?.v, 1);
  assert.equal(payload?.exp, session.expiresAt);
  assert.equal(
    await auth.verifySessionToken(env, session.token, (session.expiresAt + 1) * 1000),
    null,
    "expired session accepted"
  );
  assert.equal(
    await auth.verifySessionToken(env, `${session.token}x`, now),
    null,
    "tampered session accepted"
  );
  assert.equal(
    await auth.verifySessionToken({ ADMIN_TOKEN: "different" }, session.token, now),
    null,
    "session signed with a different key accepted"
  );
  assert.equal(await auth.verifySessionToken(env, "not-a-token", now), null);

  assert.equal(auth.safeEqualStrings("abc", "abc"), true);
  assert.equal(auth.safeEqualStrings("abc", "abd"), false);
  assert.equal(auth.safeEqualStrings("abc", "abcd"), false);

  const headerRequest = new Request("https://example.test/api/list", {
    headers: { "x-admin-token": env.ADMIN_TOKEN },
  });
  assert.equal(await auth.isAdminRequest(headerRequest, env), true);
  assert.equal(
    await auth.isAdminRequest(
      new Request("https://example.test/api/list", {
        headers: { "x-admin-token": "wrong" },
      }),
      env
    ),
    false
  );

  const cookieRequest = new Request("https://example.test/api/list", {
    headers: { cookie: `${auth.SESSION_COOKIE}=${session.token}` },
  });
  assert.equal(await auth.isAdminRequest(cookieRequest, env), true);
  assert.equal(
    await auth.isAdminRequest(
      new Request("https://example.test/api/list", {
        headers: { cookie: `${auth.SESSION_COOKIE}=${session.token}x` },
      }),
      env
    ),
    false
  );
  assert.equal(await auth.isAdminRequest(new Request("https://example.test/api/list"), env), false);

  const cookie = auth.sessionCookieHeader(session.token);
  assert.match(cookie, /^__Host-portfolio_admin=/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\//);
  assert.match(cookie, /Max-Age=3600/);
  assert.match(auth.clearSessionCookieHeader(), /Max-Age=0/);

  console.log("admin-auth self-test passed");
} finally {
  await rm(dir, { recursive: true, force: true });
}
