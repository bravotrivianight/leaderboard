// Generates the two secrets for the trivia site. Run ONCE:  node scripts/gen-keys.mjs
//   1. HMAC_KEY        - keyed-hash secret (recognizes returning emails). Stored in Supabase.
//   2. Sealed-box keys - PUBLIC key goes to Supabase (can lock emails only);
//                        PRIVATE key is shown once and must live ONLY in your password manager.
import sodium from "libsodium-wrappers";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";

if (existsSync("secrets.env")) {
  console.error("secrets.env already exists. Refusing to overwrite (that would orphan existing users).");
  process.exit(1);
}

await sodium.ready;
const b64 = (u) => sodium.to_base64(u, sodium.base64_variants.ORIGINAL);
const hmacKey = randomBytes(32).toString("hex");
const kp = sodium.crypto_box_keypair();

writeFileSync(
  "secrets.env",
  [
    `HMAC_KEY=${hmacKey}`,
    `SEAL_PUBLIC_KEY=${b64(kp.publicKey)}`,
    `# Your site's origin(s), comma-separated, no path or trailing slash. EDIT THIS before uploading.`,
    `ALLOWED_ORIGINS=https://YOUR-USERNAME.github.io`,
    "",
  ].join("\n"),
  { mode: 0o600 },
);

console.log(`
=====================  SAVE THESE IN YOUR PASSWORD MANAGER NOW  =====================

HMAC_KEY (lose it = returning players are no longer recognized):
${hmacKey}

SEAL PRIVATE KEY (lose it = stored emails can never be read; leak it = anyone with a
database copy can read emails. Never upload it anywhere, never commit it):
${b64(kp.privateKey)}

SEAL PUBLIC KEY (not secret):
${b64(kp.publicKey)}

=====================================================================================

Wrote secrets.env (HMAC key + public key + ALLOWED_ORIGINS). It does NOT contain the private key.
Next: edit ALLOWED_ORIGINS in secrets.env, then:
  npx supabase secrets set --env-file ./secrets.env
Then delete secrets.env and run 'clear' so keys leave your terminal scrollback.
`);
