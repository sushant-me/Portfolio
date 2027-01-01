/**
 * Session handling for the media admin API.
 *
 * The site's ADMIN_TOKEN is a long-lived shared secret. The browser exchanges
 * it once at /api/admin/login for a short-lived, HMAC-signed cookie. The token
 * itself is never stored by the admin page and never returned in a response
 * body. Scripts may continue to send X-Admin-Token directly.
 *
 * Session payloads contain only a version, issued-at, expiry and random ID.
 * Rotating ADMIN_TOKEN invalidates every previously issued session because the
 * token is also the HMAC signing key.
 */

export const SESSION_COOKIE = "__Host-portfolio_admin";
export const SESSION_TTL_SECONDS = 60 * 60;

const encoder = new TextEncoder();

function bytesToBase64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64UrlToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function signingKey(env) {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(env.ADMIN_TOKEN),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"]
  );
}

/** Constant-time string comparison for shared secrets. */
export function safeEqualStrings(a, b) {
  const left = encoder.encode(String(a));
  const right = encoder.encode(String(b));
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

export async function createSessionToken(env, nowMs = Date.now()) {
  const issuedAt = Math.floor(nowMs / 1000);
  const expiresAt = issuedAt + SESSION_TTL_SECONDS;
  const payload = {
    v: 1,
    iat: issuedAt,
    exp: expiresAt,
    jti: crypto.randomUUID(),
  };
  const payloadBytes = encoder.encode(JSON.stringify(payload));
  const signature = await crypto.subtle.sign(
    "HMAC",
    await signingKey(env),
    payloadBytes
  );
  return {
    token: `${bytesToBase64Url(payloadBytes)}.${bytesToBase64Url(new Uint8Array(signature))}`,
    expiresAt,
  };
}

export async function verifySessionToken(env, token, nowMs = Date.now()) {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  let payloadBytes;
  let signatureBytes;
  try {
    payloadBytes = base64UrlToBytes(parts[0]);
    signatureBytes = base64UrlToBytes(parts[1]);
  } catch {
    return null;
  }
  const valid = await crypto.subtle.verify(
    "HMAC",
    await signingKey(env),
    signatureBytes,
    payloadBytes
  );
  if (!valid) return null;
  let payload;
  try {
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }
  if (!payload || payload.v !== 1) return null;
  const nowSeconds = Math.floor(nowMs / 1000);
  if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)) return null;
  if (payload.iat > nowSeconds + 60 || payload.exp <= nowSeconds) return null;
  return payload;
}

export function getCookie(request, name) {
  const header = request.headers.get("cookie") || "";
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return "";
}

export function sessionCookieHeader(token, maxAge = SESSION_TTL_SECONDS) {
  return `${SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearSessionCookieHeader() {
  return `${SESSION_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict`;
}

export async function currentSession(request, env) {
  if (!env.ADMIN_TOKEN) return null;
  return verifySessionToken(env, getCookie(request, SESSION_COOKIE));
}

/**
 * True for a valid X-Admin-Token header (scripts) or a valid session cookie
 * (the admin page). If both are present, either valid credential is enough.
 */
export async function isAdminRequest(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const header = request.headers.get("x-admin-token") || "";
  if (header && safeEqualStrings(header, env.ADMIN_TOKEN)) return true;
  return (await currentSession(request, env)) !== null;
}

export function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}
