// POST /join  { token, ticket, email, team_name, contact_ok, website(honeypot) }
// Adds this email to an existing team (matched by any name the team has ever used).
// If the person was on another team, they are moved. Points belong to teams, never to people.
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

    if (typeof b.website === "string" && b.website !== "") return json(req, { status: "joined" });

    if (await rateLimited(`join:${await clientKey(req)}`, 20, 3600)) return fail(req, "rate_limited", 429);
    if (!(await validateTicket(b.token, b.ticket))) return fail(req, "invalid_or_expired_token", 403);

    const email = cleanEmail(b.email);
    const name = cleanName(b.team_name);
    if (!email) return fail(req, "bad_email", 400);
    if (!name) return fail(req, "bad_team_name", 400);

    const { data, error } = await admin.rpc("api_join", {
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
