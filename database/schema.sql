-- ============================================================
-- Trivia Leaderboard: database schema (Step 1)
-- Run this once in Supabase: SQL Editor > New query > paste > Run
-- ============================================================

-- ---------- Helpers ----------

-- Normalizes a team name so "The  Quizzards" and "the quizzards" count as duplicates
create or replace function public.normalize_name(t text)
returns text language sql immutable as $$
  select lower(regexp_replace(btrim(t), '\s+', ' ', 'g'))
$$;

-- ---------- Tables ----------

-- A team is just a permanent ID. Names live in team_names.
create table public.teams (
  id              uuid primary key default gen_random_uuid(),
  captain_user_id uuid,                       -- FK added below (circular with users)
  is_claimed      boolean not null default true,  -- false = created from a CSV, nobody has signed up for it yet
  created_at      timestamptz not null default now()
);

-- One row per event (trivia night)
create table public.events (
  id          uuid primary key default gen_random_uuid(),
  event_date  date not null unique,
  rename_open boolean not null default true,  -- teams may rename while this is true for the latest event
  created_at  timestamptz not null default now()
);

-- Every name a team has ever used. Names stay reserved until purged.
create table public.team_names (
  id         uuid primary key default gen_random_uuid(),
  team_id    uuid not null references public.teams(id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 50),
  name_key   text not null generated always as (public.normalize_name(name)) stored,
  is_current boolean not null default true,
  event_id   uuid references public.events(id), -- the event during which this rename happened (null = original name)
  purged_at  timestamptz,                       -- set by the yearly purge; frees the name for reuse
  created_at timestamptz not null default now()
);
-- No two un-purged names may match (current OR former)
create unique index team_names_unique_active on public.team_names (name_key) where purged_at is null;
-- Each team has exactly one current name
create unique index team_names_one_current on public.team_names (team_id) where is_current;
-- One rename per team per event
create unique index team_names_one_rename_per_event on public.team_names (team_id, event_id) where event_id is not null;

-- Players. Never stores a plain email.
create table public.users (
  id               uuid primary key default gen_random_uuid(),
  email_hmac       text not null unique,   -- keyed hash: lets us recognize a returning email, can't be reversed
  email_ciphertext text not null,          -- sealed-box encrypted email: only the offline private key can read it
  contact_ok       boolean not null default false,
  unsubscribed_at  timestamptz,
  team_id          uuid references public.teams(id) on delete set null,
  created_at       timestamptz not null default now()
);
create index users_team_idx on public.users (team_id);

alter table public.teams
  add constraint teams_captain_fk foreign key (captain_user_id)
  references public.users(id) on delete set null;

-- One row per CSV upload, so a whole upload can be undone
create table public.upload_batches (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null references public.events(id),
  uploaded_by uuid references auth.users(id),
  row_count   int not null default 0,
  created_at  timestamptz not null default now(),
  undone_at   timestamptz
);

-- Points per team per event. All-time totals are SUMs of this table.
create table public.scores (
  id       uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  team_id  uuid not null references public.teams(id) on delete cascade,
  batch_id uuid not null references public.upload_batches(id) on delete cascade,
  points   int  not null,
  unique (event_id, team_id)
);
create index scores_team_idx on public.scores (team_id);

-- Rotating QR-code tokens
create table public.signup_tokens (
  token      text primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

-- Simple rate limiting, used by the server functions
create table public.rate_limits (
  key          text not null,
  window_start timestamptz not null,
  hits         int not null default 1,
  primary key (key, window_start)
);

-- Who counts as an admin (must also exist in Supabase Authentication > Users)
create table public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);

-- ---------- Admin check ----------

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.admins where user_id = auth.uid())
$$;

-- ---------- Row Level Security ----------
-- RLS on + no public policies = the public cannot touch any table directly.
-- The public only gets get_leaderboard() below. Server functions use the
-- service_role key, which bypasses RLS. Admins get full access via is_admin().

do $$
declare t text;
begin
  foreach t in array array['teams','events','team_names','users','upload_batches',
                           'scores','signup_tokens','rate_limits','admins']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format(
      'create policy "admin full access" on public.%I for all to authenticated
         using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- ---------- Public leaderboard ----------
-- p_since = null  -> all-time
-- p_since = date  -> only events on/after that date (e.g. start of a season)
-- rank_change: positive = moved up, negative = moved down, null = new on the board

create or replace function public.get_leaderboard(p_since date default null)
returns table (
  place        int,
  team_id      uuid,
  display_name text,
  total_points bigint,
  last_points  int,
  prev_place   int,
  rank_change  int
)
language sql stable security definer set search_path = public as $$
  with ev as (
    select e.id, row_number() over (order by e.event_date desc) as rn
    from events e
    where (p_since is null or e.event_date >= p_since)
      and exists (select 1 from scores s where s.event_id = e.id)
  ),
  tot_now as (
    select s.team_id, sum(s.points) as pts
    from scores s join ev on ev.id = s.event_id
    group by s.team_id
  ),
  tot_prev as (
    select s.team_id, sum(s.points) as pts
    from scores s join ev on ev.id = s.event_id
    where ev.rn >= 2
    group by s.team_id
  ),
  rank_now as (
    select team_id, pts, rank() over (order by pts desc) as r from tot_now
  ),
  rank_prev as (
    select team_id, rank() over (order by pts desc) as r from tot_prev
  ),
  last_pts as (
    select s.team_id, s.points
    from scores s join ev on ev.id = s.event_id and ev.rn = 1
  )
  select
    rn_.r::int,
    t.id,
    cur.name || coalesce(' formerly ' || fm.name, ''),
    rn_.pts::bigint,
    coalesce(lp.points, 0)::int,
    rp.r::int,
    case when rp.r is null then null else (rp.r - rn_.r)::int end
  from rank_now rn_
  join teams t on t.id = rn_.team_id
  join team_names cur on cur.team_id = t.id and cur.is_current
  left join lateral (
    select n.name from team_names n
    where n.team_id = t.id and not n.is_current and n.purged_at is null
    order by n.created_at desc limit 1
  ) fm on true
  left join rank_prev rp on rp.team_id = t.id
  left join last_pts lp on lp.team_id = t.id
  order by rn_.r, cur.name;
$$;

grant execute on function public.get_leaderboard(date) to anon, authenticated;

-- ---------- Yearly name purge (admin only) ----------
-- Frees every FORMER name for reuse. Current names and all points are untouched.

create or replace function public.purge_old_names()
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.is_admin() then
    raise exception 'admins only';
  end if;
  update team_names set purged_at = now()
   where not is_current and purged_at is null;
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.purge_old_names() from public, anon;
grant execute on function public.purge_old_names() to authenticated;
