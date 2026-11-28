// GET /check-token?t=XXXX  ->  { valid: true, ticket } | { valid: false }
// The signup page calls this on load. If the QR code is stale it shows "scan again".
import { clientKey, cleanToken, fail, handleOptions, json, makeTicket, rateLimited, tokenIsLive } from "../_shared/common.ts";

Deno.serve(async (req) => {
  const pre = handleOptions(req);
  if (pre) return pre;
  try {
    if (await rateLimited(`token:${await clientKey(req)}`, 60, 3600)) return fail(req, "rate_limited", 429);
    const token = cleanToken(new URL(req.url).searchParams.get("t"));
    if (!token || !(await tokenIsLive(token))) return json(req, { valid: false });
    return json(req, { valid: true, ticket: await makeTicket(token) });
  } catch (e) {
    console.error(e);
    return fail(req, "server_error", 500);
  }
});
