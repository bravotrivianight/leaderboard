// POST /rename  { email, new_name }
// Captain-only. One rename per team per event, while that event's rename window is open.
// No QR token needed (people rename after leaving the venue); limited per IP and per email instead.
import {
  admin, cleanEmail, cleanName, clientKey, fail, handleOptions, hmacHex, json, rateLimited,
  readJson, STATUS_HTTP,
} from "../_shared/common.ts";

Deno.serve(async (req) => {
  const pre = handleOptions(req);
  if (pre) return pre;
  if (req.method !== "POST") return fail(req, "method_not_allowed", 405);
  try {
    const b = await readJson(req);
    if (!b) return fail(req, "bad_request", 400);

    if (await rateLimited(`rename:ip:${await clientKey(req)}`, 20, 3600)) return fail(req, "rate_limited", 429);

    const email = cleanEmail(b.email);
    const name = cleanName(b.new_name);
    if (!email) return fail(req, "bad_email", 400);
    if (!name) return fail(req, "bad_team_name", 400);

    const emailHmac = await hmacHex(`email:${email}`);
    if (await rateLimited(`rename:email:${emailHmac.slice(0, 32)}`, 6, 3600)) return fail(req, "rate_limited", 429);

    const { data, error } = await admin.rpc("api_rename", { p_email_hmac: emailHmac, p_new_name: name });
    if (error) throw error;
    return json(req, data, STATUS_HTTP[data?.status] ?? 200);
  } catch (e) {
    console.error(e);
    return fail(req, "server_error", 500);
  }
});
