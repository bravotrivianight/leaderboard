// POST /unsubscribe  { email }
// Always answers the same way whether or not the email is known (so it can't be used to
// check who has signed up). Stops all contact; the encrypted email is kept so the person
// is still recognized if they come back.
import {
  admin, cleanEmail, clientKey, fail, handleOptions, hmacHex, json, rateLimited, readJson,
} from "../_shared/common.ts";

Deno.serve(async (req) => {
  const pre = handleOptions(req);
  if (pre) return pre;
  if (req.method !== "POST") return fail(req, "method_not_allowed", 405);
  try {
    const b = await readJson(req);
    if (!b) return fail(req, "bad_request", 400);
    if (await rateLimited(`unsub:${await clientKey(req)}`, 10, 3600)) return fail(req, "rate_limited", 429);

    const email = cleanEmail(b.email);
    if (!email) return fail(req, "bad_email", 400);

    const { error } = await admin.rpc("api_unsubscribe", { p_email_hmac: await hmacHex(`email:${email}`) });
    if (error) throw error;
    return json(req, { status: "ok" });
  } catch (e) {
    console.error(e);
    return fail(req, "server_error", 500);
  }
});
