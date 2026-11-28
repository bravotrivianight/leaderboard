// Pure input-cleaning helpers (no Deno APIs, so they can be unit-tested anywhere).
// Keep these rules in sync with the team_names_clean check in schema_v3_names.sql.

// Control chars, soft hyphen, zero-width space, direction marks/overrides/isolates, BOM.
// NOT removed: zero-width joiner (U+200D) and variation selectors, which emoji need.
const INVISIBLE =
  /[\u0001-\u001F\u007F-\u009F\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const SPACEY = /[\t\n\r\f\v\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/g;

/** Returns the cleaned name exactly as the person wrote it (case, emoji, punctuation kept), or null if unusable. */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw
    .normalize("NFC")
    .replace(SPACEY, " ")
    .replace(INVISIBLE, "")
    .replace(/\s+/g, " ")
    .trim();
  const length = [...s].length; // count characters, not UTF-16 units
  if (length < 1 || length > 50) return null;
  return s;
}

/** Lowercased, trimmed email, or null if it doesn't look like one. */
export function cleanEmail(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.normalize("NFKC").trim().toLowerCase();
  if (s.length < 3 || s.length > 254) return null;
  if (/[\u0000-\u001F\u007F-\u009F\s]/.test(s)) return null;
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(s)) return null;
  return s;
}

/** Normalizes a QR token typed or scanned by a person. */
export function cleanToken(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toUpperCase();
  return /^[A-Z0-9]{6,32}$/.test(s) ? s : null;
}
