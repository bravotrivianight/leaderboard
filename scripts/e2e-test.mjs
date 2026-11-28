// End-to-end test against your LIVE Supabase project (needs Node 20+).
//   node scripts/e2e-test.mjs <live-QR-token>
// It signs up a throwaway team, searches for it every way a person would, joins it, renames it
// (if a rename window is open), and unsubscribes. It prints PASS/FAIL per check and the SQL to clean up.
// Reads supabase_url and the anon key from _config.yml (override with SUPABASE_URL / ANON_KEY env vars).
import { readFileSync } from "node:fs";

const token = process.argv[2];
if (!token) { console.error("Usage: node scripts/e2e-test.mjs <token>   (get one: select public.mint_daily_token();)"); process.exit(2); }

const cfg = (() => { try { return readFileSync("_config.yml", "utf8"); } catch { return ""; } })();
const grab = (k) => (cfg.match(new RegExp(`^${k}:\\s*"?([^"\\n]+)"?`, "m")) || [])[1];
const URL_ = (process.env.SUPABASE_URL || grab("supabase_url") || "").replace(/\/$/, "");
const KEY = process.env.ANON_KEY || grab("supabase_anon_key") || "";
if (!URL_ || !KEY || KEY.startsWith("PASTE")) { console.error("Missing supabase_url / anon key (_config.yml)."); process.exit(2); }

const stamp = Date.now().toString(36);
const NAME = `E2E Squad ${stamp}`;
const NEW_NAME = `E2E Renamed ${stamp}`;
const emails = ["a", "b", "c"].map((x) => `e2e-${stamp}-${x}@example.com`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (ok, label, extra = "") => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? "  -> " + extra : ""}`); };
const info = (label, extra = "") => console.log(`INFO  ${label}${extra ? "  -> " + extra : ""}`);

async function fn(name, { query, body } = {}) {
  const u = `${URL_}/functions/v1/${name}${query ? "?" + new URLSearchParams(query) : ""}`;
  const res = await fetch(u, body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {});
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
async function rpc(name, args = {}) {
  const headers = { "Content-Type": "application/json", apikey: KEY };
  if (KEY.startsWith("eyJ")) headers.Authorization = `Bearer ${KEY}`;
  const res = await fetch(`${URL_}/rest/v1/rpc/${name}`, { method: "POST", headers, body: JSON.stringify(args) });
  if (!res.ok) return { error: `HTTP ${res.status} ${await res.text()}` };
  return { rows: await res.json() };
}
const names = (r) => (r.rows || []).map((x) => x.team_name);

console.log(`Testing ${URL_} with throwaway team "${NAME}"\n`);

// 1. token + ticket
const t = await fn("check-token", { query: { t: token } });
check(t.data.valid === true && !!t.data.ticket, "check-token accepts the QR token", JSON.stringify(t.data).slice(0, 60));
if (!t.data.ticket) { console.log("\nStopping: mint a fresh token with  select public.mint_daily_token();"); process.exit(1); }
const ticket = t.data.ticket;
await sleep(4200);
const base = { token, ticket, contact_ok: true, website: "" };

// 2. sign up
const s1 = await fn("signup", { body: { ...base, email: emails[0], team_name: NAME } });
check(s1.data.status === "created", "signup creates the team", JSON.stringify(s1.data));

// 3. FIND IT every way a person would
const exact = await rpc("search_teams", { p_query: NAME });
check(names(exact).includes(NAME), "search_teams finds it by exact name", exact.error || JSON.stringify(names(exact)));
const partial = await rpc("search_teams", { p_query: "e2e squad" });
check(names(partial).includes(NAME), "search_teams finds it by partial, lowercase text", partial.error || "");
const oneChar = await rpc("search_teams", { p_query: "e" });
check((oneChar.rows || []).length === 0, "1-character search returns nothing (by design)");
const wild = await rpc("search_teams", { p_query: "%%" });
check((wild.rows || []).length === 0, "wildcard characters are treated literally");

// 3b. the public "registered, waiting for first score" list
const waiting = await rpc("get_unranked_teams", { p_days: 60 });
check(!waiting.error, "get_unranked_teams works", waiting.error ? waiting.error + "  (run database/schema_v6_unranked.sql)" : `${(waiting.rows || []).length} waiting`);
check(names(waiting).includes(NAME), "the new team is on the waiting list", JSON.stringify(names(waiting)).slice(0, 80));

// 4. leaderboard (new teams have no points yet, so they should NOT be ranked)
const board = await rpc("get_leaderboard");
check(!board.error, "get_leaderboard works", board.error || `${(board.rows || []).length} ranked teams`);
const ranked = (board.rows || []).some((r) => r.display_name.includes(NAME));
info(`new team is ${ranked ? "" : "NOT "}on the ranked leaderboard`, "expected: not ranked until its first scored night");

// 5. a teammate joins using different capitalization
const j = await fn("join", { body: { ...base, email: emails[1], team_name: NAME.toLowerCase() } });
check(j.data.status === "joined" && j.data.team_name === NAME, "teammate joins with different capitalization", JSON.stringify(j.data));

// 6. rename (needs an open rename window = a counted event uploaded in the last 6 days)
const r1 = await fn("rename", { body: { email: emails[0], new_name: NEW_NAME } });
const notCap = await fn("rename", { body: { email: emails[1], new_name: "Nope " + stamp } });
check(notCap.data.status === "not_captain" || notCap.data.status === "rename_closed", "non-captain cannot rename", JSON.stringify(notCap.data));
if (r1.data.status === "renamed") {
  check(true, "captain renames the team", JSON.stringify(r1.data));
  const byNew = await rpc("search_teams", { p_query: NEW_NAME });
  check(names(byNew).includes(NEW_NAME), "search finds it by the NEW name", byNew.error || "");
  const byOld = await rpc("search_teams", { p_query: NAME });
  check(names(byOld).includes(NEW_NAME), "search finds it by the FORMER name (returns the new name)", byOld.error || JSON.stringify(names(byOld)));
  const j2 = await fn("join", { body: { ...base, email: emails[2], team_name: NAME } });
  check(j2.data.status === "joined" && j2.data.team_name === NEW_NAME, "joining by the former name works", JSON.stringify(j2.data));
} else if (r1.data.status === "rename_closed") {
  info("rename skipped: no open rename window", "to test it: insert into public.events (event_date, theme) values (current_date, 'E2E'); then rerun");
} else {
  check(false, "captain rename", JSON.stringify(r1.data));
}

// 7. unsubscribe
const u = await fn("unsubscribe", { body: { email: emails[2] } });
check(u.data.status === "ok", "unsubscribe responds ok", JSON.stringify(u.data));

console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED"}`);
console.log(`\nCleanup (SQL Editor):
  delete from public.teams where id in (select team_id from public.team_names where name like 'E2E %');
  delete from public.users where team_id is null and created_at > now() - interval '2 hours';
  delete from public.events where theme = 'E2E';`);
process.exit(failures ? 1 : 0);
