import { clearSessionCookieHeader, jsonResponse } from "../../_lib/admin-auth.js";

export async function onRequestPost() {
  return jsonResponse({ ok: true }, 200, {
    "set-cookie": clearSessionCookieHeader(),
  });
}
