// Shared helpers for the public Edge Functions.
import { createClient } from "npm:@supabase/supabase-js@2";
import sodium from "npm:libsodium-wrappers@0.7.15";

export { cleanEmail, cleanName, cleanToken } from "./clean.ts";
import { cleanToken } from "./clean.ts";

// ---------- Supabase client (service role: bypasses RLS; never exposed to browsers) ----------
export const admin = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

// ---------- CORS / responses ----------
const ALLOWED = (Deno.env.get("ALLOWED_ORIGINS") ?? "")
  .split(",").map((s) => s.trim()).filter(Boolean);
const DEV_ORIGINS = ["http://localhost:4000", "http://127.0.0.1:4000"]; // local `jekyll serve`

function corsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get("origin") ?? "";
  const ok = ALLOWED.includes(origin) || DEV_ORIGINS.includes(origin);
  return {
    ...(ok ? { "Access-Control-Allow-Origin": origin } : {}),
    "Vary": "Origin",
    "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  };
}

export function handleOptions(req: Request): Response | null {
  return req.method === "OPTIONS"
    ? new Response(null, { status: 204, headers: corsHeaders(req) })
    : null;
}

export function json(req: Request, body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(req), "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function readJson(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" ? b as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

// ---------- Keyed hashing (HMAC-SHA256) ----------
const enc = new TextEncoder();
let _key: Promise<CryptoKey> | null = null;

function hmacKey(): Promise<CryptoKey> {
  const hex = Deno.env.get("HMAC_KEY");
  if (!hex || !/^[0-9a-f]{64}$/i.test(hex)) throw new Error("HMAC_KEY secret missing or malformed");
  const bytes = Uint8Array.from(hex.match(/../g)!.map((h) => parseInt(h, 16)));
  _key ??= crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return _key;
}

/** HMAC-SHA256 as hex. Callers add a prefix ("email:", "ip:", ...) so digests can't be reused across purposes. */
export async function hmacHex(message: string): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(), enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------- Email encryption (libsodium sealed box) ----------
// We only hold the PUBLIC key, so this function can lock emails but never unlock them.
export async function sealEmail(email: string): Promise<string> {
  await sodium.ready;
  const pub = Deno.env.get("SEAL_PUBLIC_KEY");
  if (!pub) throw new Error("SEAL_PUBLIC_KEY secret missing");
  const pk = sodium.from_base64(pub, sodium.base64_variants.ORIGINAL);
  return sodium.to_base64(sodium.crypto_box_seal(email, pk), sodium.base64_variants.ORIGINAL);
}

// ---------- Rate limiting ----------
/** Stores only an HMAC of the IP address, never the address itself. */
export async function clientKey(req: Request): Promise<string> {
  const ip = req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
  return (await hmacHex(`ip:${ip}`)).slice(0, 32);
}

/** True if this key has exceeded `max` hits in the current window. Fails closed on errors. */
export async function rateLimited(key: string, max: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await admin.rpc("api_rate_limit", {
    p_key: key, p_max: max, p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error("rate limit error", error.message);
    return true;
  }
  return data !== true;
}

// ---------- QR token + ticket ----------
export async function tokenIsLive(token: string): Promise<boolean> {
  const { data, error } = await admin
    .from("signup_tokens").select("token")
    .eq("token", token).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (error) console.error("tokenIsLive query failed:", error.message);
  return !!data;
}

/** A ticket proves the form was loaded with a valid token at a known time (can't be forged without the key). */
export async function makeTicket(token: string): Promise<string> {
  const ts = Date.now().toString();
  return `${ts}.${await hmacHex(`ticket:${ts}:${token}`)}`;
}

const MIN_FORM_MS = 3_000;            // humans can't fill the form faster than this
const MAX_FORM_MS = 2 * 3600_000;     // a form left open for 2 hours must be reloaded

export async function validateTicket(rawToken: unknown, ticket: unknown): Promise<boolean> {
  const token = cleanToken(rawToken);
  if (!token || typeof ticket !== "string") return false;
  const [ts, sig] = ticket.split(".");
  const age = Date.now() - Number(ts);
  if (!(age >= MIN_FORM_MS && age <= MAX_FORM_MS)) return false;
  if (!sig || !safeEqual(sig, await hmacHex(`ticket:${ts}:${token}`))) return false;
  return await tokenIsLive(token);
}

// ---------- Mapping DB result statuses to HTTP codes ----------
export const STATUS_HTTP: Record<string, number> = {
  created: 200, claimed: 200, exists: 200, joined: 200, already_member: 200,
  renamed: 200, formatting_updated: 200, unchanged: 200,
  name_taken: 409, rename_closed: 409, already_renamed: 409,
  not_found: 404, team_not_found: 404, not_captain: 403,
};

export function fail(req: Request, error: string, status: number): Response {
  return json(req, { error }, status);
}