/**
 * Origin lock for the Pages project.
 *
 * Enhancing Security Guard is the only intended client of the Pages origin.
 * Requests through the guard carry a fixed header; direct pages.dev requests
 * do not. The expected value is a Pages secret and is never committed here.
 */

const HEADER = "x-esg-origin-token";

const deny = (body, status) =>
  new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });

export async function onRequest(context) {
  const expected = context.env.ESG_ORIGIN_TOKEN;
  if (!expected) return deny("origin unavailable", 503);
  const provided = context.request.headers.get(HEADER) || "";
  if (!safeEqual(provided, expected)) return deny("forbidden", 403);
  return context.next();
}

function safeEqual(a, b) {
  let diff = a.length === b.length ? 0 : 1;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
