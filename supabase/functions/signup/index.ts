// POST /signup  { token, ticket, email, team_name, contact_ok, website(honeypot) }
// Creates a team (or claims an unclaimed one made from a CSV) with this person as captain.
import {
  admin, cleanEmail, cleanName, clientKey, fail, handleOptions, hmacHex, json, rateLimited,
  readJson, sealEmail, STATUS_HTTP, validateTicket,
} from "../_shared/common.ts";

Deno.serve(async (req) => {
  const pre = handleOptions(req);
  if (pre) return pre;
  if (req.method !== "POST") return fail(req, "method_not_allowed", 405);
  try {
    const b = await readJson(req);
    if (!b) return fail(req, "bad_request", 400);

    // Honeypot: real people never see this field. Bots get a fake success and nothing is saved.
    if (typeof b.website === "string" && b.website !== "") return json(req, { status: "created" });

    if (await rateLimited(`signup:${await clientKey(req)}`, 10, 3600)) return fail(req, "rate_limited", 429);
    if (!(await validateTicket(b.token, b.ticket))) return fail(req, "invalid_or_expired_token", 403);

    const email = cleanEmail(b.email);
    const name = cleanName(b.team_name);
    if (!email) return fail(req, "bad_email", 400);
    if (!name) return fail(req, "bad_team_name", 400);

    const { data, error } = await admin.rpc("api_signup", {
      p_email_hmac: await hmacHex(`email:${email}`),
      p_email_ct: await sealEmail(email),
      p_contact_ok: b.contact_ok === true,
      p_team_name: name,
    });
    if (error) throw error;
    return json(req, data, STATUS_HTTP[data?.status] ?? 200);
  } catch (e) {
    console.error(e);
    return fail(req, "server_error", 500);
  }
});
