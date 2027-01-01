import { currentSession, jsonResponse } from "../../_lib/admin-auth.js";

export async function onRequestGet({ request, env }) {
  const session = await currentSession(request, env);
  if (!session) return jsonResponse({ error: "unauthorized" }, 401);
  return jsonResponse({
    ok: true,
    expires_at: new Date(session.exp * 1000).toISOString(),
  });
}
