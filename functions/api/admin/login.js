import {
  createSessionToken,
  jsonResponse,
  safeEqualStrings,
  sessionCookieHeader,
} from "../../_lib/admin-auth.js";

const MAX_BODY = 4096;

export async function onRequestPost({ request, env }) {
  if (!env.ADMIN_TOKEN) {
    return jsonResponse({ error: "ADMIN_TOKEN is not set on this project" }, 503);
  }
  const declared = Number(request.headers.get("content-length") || "0");
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    return jsonResponse({ error: "request body too large" }, 413);
  }
  const raw = await request.text();
  if (raw.length > MAX_BODY) {
    return jsonResponse({ error: "request body too large" }, 413);
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return jsonResponse({ error: "expected JSON" }, 400);
  }
  const provided = body && typeof body.token === "string" ? body.token : "";
  if (!safeEqualStrings(provided, env.ADMIN_TOKEN)) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  const session = await createSessionToken(env);
  return jsonResponse(
    {
      ok: true,
      expires_at: new Date(session.expiresAt * 1000).toISOString(),
      ttl_seconds: 60 * 60,
    },
    200,
    { "set-cookie": sessionCookieHeader(session.token) }
  );
}
