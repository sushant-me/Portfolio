import { currentSession, jsonResponse } from "../../_lib/admin-auth.js";

export async function onRequestGet({ request, env }) {
  if (!env.ADMIN_TOKEN) {
    return jsonResponse({ error: "ADMIN_TOKEN is not set on this project" }, 503);
  }
  const session = await currentSession(request, env);
  if (!session) return jsonResponse({ ok: true, authenticated: false });
  return jsonResponse({
    ok: true,
    authenticated: true,
    expires_at: new Date(session.exp * 1000).toISOString(),
  });
}
