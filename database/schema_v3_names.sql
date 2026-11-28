-- ============================================================
-- Schema v3: team names stored AS WRITTEN, safely
-- Run after schema.sql and schema_v2.sql. Safe on a fresh database
-- (the stored name_key column is NOT recomputed for existing rows).
-- ============================================================

-- 1) Stronger duplicate detection. The display name is untouched; only the
--    hidden name_key changes. Two names collide if they match after:
--      - Unicode compatibility folding (full-width "ＡＢＣ" = "ABC", "ﬁ" = "fi")
--      - lowercasing
--      - removing invisible / direction-control characters
--      - removing all spaces and punctuation
--    So "The Quizzards", "the quizzards!" and "T.h.e Quizzards" are one name.
--    Names made only of symbols/emoji fall back to the folded text.
create or replace function public.normalize_name(t text)
returns text language sql immutable as $$
  select coalesce(
           nullif(regexp_replace(s.stripped, '[[:punct:][:space:]]+', '', 'g'), ''),
           s.stripped
         )
  from (
    select regexp_replace(
             lower(normalize(btrim(t), NFKC)),
             '[\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]',
             '', 'g'
           ) as stripped
  ) s
$$;

-- 2) Database-level guard (belt and suspenders; the server function cleans
--    names first, this makes sure nothing sneaks in any other way).
--    Rejects: control characters, invisible characters, text-direction overrides,
--    leading/trailing whitespace, and runs of 2+ whitespace characters.
--    Deliberately ALLOWED: zero-width joiner (U+200D) and variation selectors,
--    because emoji sequences like family/flag/skin-tone emoji need them.
alter table public.team_names
  drop constraint if exists team_names_clean;

alter table public.team_names
  add constraint team_names_clean check (
    name !~ '[\u0001-\u001F\u007F-\u009F\u00AD\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'
    and name = btrim(name)
    and name !~ '\s\s'
  );
