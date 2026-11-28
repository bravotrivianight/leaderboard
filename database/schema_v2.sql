-- ============================================================
-- Trivia Leaderboard: schema v2 (run AFTER schema.sql)
-- Supabase: SQL Editor > New query > paste > Run
--
-- Adds: richer events, seasons + venues, full rank history,
--       event placement stats, admin analytics, scheduled jobs.
-- ============================================================

-- ---------- Venues and seasons ----------

create table if not exists public.venues (
  id         uuid primary key default gen_random_uuid(),
  name       text not null unique,
  created_at timestamptz not null default now()
);

-- A season is just a start date. The leaderboard can be filtered by it.
-- No data is ever deleted when a season starts.
create table if not exists public.seasons (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  starts_on  date not null unique,
  created_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['venues','seasons']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('drop policy if exists "admin full access" on public.%I', t);
    execute format(
      'create policy "admin full access" on public.%I for all to authenticated
         using (public.is_admin()) with check (public.is_admin())', t);
  end loop;
end $$;

-- ---------- Richer events ----------

-- Two events may share a date (e.g. an early slot and a main slot)
alter table public.events drop constraint if exists events_event_date_key;

alter table public.events
  add column if not exists theme text,
  add column if not exists status text not null default 'completed'
      check (status in ('scheduled','completed','cancelled')),
  add column if not exists format text not null default 'regular'
      check (format in ('regular','brunch','pop_up','private')),
  add column if not exists start_slot text not null default 'main'
      check (start_slot in ('early','main')),
  add column if not exists has_drag boolean not null default false,
  add column if not exists performer text,
  add column if not exists host text,
  add column if not exists ticketed boolean not null default false,
  add column if not exists sold_out boolean not null default false,
  add column if not exists headcount int check (headcount >= 0),
  add column if not exists headcount_estimated boolean not null default false,
  add column if not exists counts_for_leaderboard boolean,
  add column if not exists notes text,
  add column if not exists venue_id uuid references public.venues(id),
  add column if not exists rename_closes_at timestamptz not null default (now() + interval '6 days');

create unique index if not exists events_date_slot_unique on public.events (event_date, start_slot);

-- Special events (brunch, pop-up, private) do NOT count unless explicitly set to true.
-- Regular events (including drag nights) count by default.
create or replace function public.events_defaults()
returns trigger language plpgsql as $$
begin
  if new.counts_for_leaderboard is null then
    new.counts_for_leaderboard := (new.format = 'regular');
  end if;
  return new;
end $$;

drop trigger if exists events_defaults_trg on public.events;
create trigger events_defaults_trg before insert on public.events
  for each row execute function public.events_defaults();

-- Table is empty on a fresh start; if it ever isn't, backfill first
update public.events set counts_for_leaderboard = (format = 'regular') where counts_for_leaderboard is null;
alter table public.events alter column counts_for_leaderboard set not null;

-- ---------- Rank history engine (internal) ----------
-- One row per team per counted event: the team's cumulative total, its rank
-- after that event, its rank after the PREVIOUS event, and the change.
-- rank_change: positive = moved up N places, negative = dropped N, null = new.
-- Teams that skip an event still get a row (their rank can still change).

create or replace function public.standings_grid(p_since date default null)
returns table (
  team_id      uuid,
  seq          int,
  event_id     uuid,
  event_date   date,
  theme        text,
  night_points int,
  total_points bigint,
  place        int,
  prev_place   int,
  rank_change  int,
  is_latest    boolean
)
language sql stable security definer set search_path = public as $$
  with ev as (
    select e.id, e.event_date, e.theme,
           row_number() over (order by e.event_date, e.start_slot, e.created_at)::int as seq
    from events e
    where e.counts_for_leaderboard
      and e.status = 'completed'
      and (p_since is null or e.event_date >= p_since)
      and exists (select 1 from scores s where s.event_id = e.id)
  ),
  teams_in as (
    select distinct s.team_id from scores s join ev on ev.id = s.event_id
  ),
  grid as (
    select t.team_id, ev.seq, ev.id as event_id, ev.event_date, ev.theme,
           s.points as night_points,
           sum(coalesce(s.points, 0)) over (partition by t.team_id order by ev.seq) as total_points,
           count(s.points) over (partition by t.team_id order by ev.seq) as played_so_far
    from teams_in t
    cross join ev
    left join scores s on s.team_id = t.team_id and s.event_id = ev.id
  ),
  ranked as (
    select g.*, rank() over (partition by g.seq order by g.total_points desc)::int as place
    from grid g
    where g.played_so_far > 0
  )
  select r.team_id, r.seq, r.event_id, r.event_date, r.theme,
         r.night_points::int,
         r.total_points::bigint,
         r.place,
         lag(r.place) over (partition by r.team_id order by r.seq)::int,
         (lag(r.place) over (partition by r.team_id order by r.seq) - r.place)::int,
         (r.seq = max(r.seq) over ())
  from ranked r;
$$;

revoke execute on function public.standings_grid(date) from public, anon, authenticated;

-- ---------- Public functions ----------

-- Standings as of any event (null = latest). p_since filters to a season.
create or replace function public.get_event_standings(p_event_id uuid default null, p_since date default null)
returns table (
  place         int,
  team_id       uuid,
  display_name  text,
  total_points  bigint,
  last_points   int,
  prev_place    int,
  rank_change   int
)
language sql stable security definer set search_path = public as $$
  select g.place,
         g.team_id,
         cur.name || coalesce(' formerly ' || fm.name, ''),
         g.total_points,
         coalesce(g.night_points, 0)::int,
         g.prev_place,
         g.rank_change
  from public.standings_grid(p_since) g
  join team_names cur on cur.team_id = g.team_id and cur.is_current
  left join lateral (
    select n.name from team_names n
    where n.team_id = g.team_id and not n.is_current and n.purged_at is null
    order by n.created_at desc limit 1
  ) fm on true
  where (p_event_id is null and g.is_latest) or g.event_id = p_event_id
  order by g.place, cur.name;
$$;

-- Same shape as v1, now a thin wrapper
create or replace function public.get_leaderboard(p_since date default null)
returns table (
  place         int,
  team_id       uuid,
  display_name  text,
  total_points  bigint,
  last_points   int,
  prev_place    int,
  rank_change   int
)
language sql stable security definer set search_path = public as $$
  select * from public.get_event_standings(null, p_since);
$$;

-- One team's rank over time (for a rank-history chart)
create or replace function public.get_team_history(p_team_id uuid, p_since date default null)
returns table (
  event_id     uuid,
  event_date   date,
  theme        text,
  points       int,
  total_points bigint,
  place        int,
  rank_change  int
)
language sql stable security definer set search_path = public as $$
  select g.event_id, g.event_date, g.theme, coalesce(g.night_points, 0)::int,
         g.total_points, g.place, g.rank_change
  from public.standings_grid(p_since) g
  where g.team_id = p_team_id
  order by g.seq;
$$;

-- Wins, podiums, and attendance for one team (counted events only)
create or replace function public.get_team_profile(p_team_id uuid)
returns table (
  events_played int,
  wins          int,
  podiums       int,
  first_played  date,
  last_played   date
)
language sql stable security definer set search_path = public as $$
  with placed as (
    select s.team_id, e.event_date,
           rank() over (partition by s.event_id order by s.points desc) as pl
    from scores s
    join events e on e.id = s.event_id
    where e.counts_for_leaderboard and e.status = 'completed'
  )
  select count(*)::int,
         (count(*) filter (where pl = 1))::int,
         (count(*) filter (where pl <= 3))::int,
         min(event_date),
         max(event_date)
  from placed
  where team_id = p_team_id;
$$;

-- Recent counted events, for a "pick a night" dropdown
create or replace function public.get_recent_events(p_limit int default 12)
returns table (event_id uuid, event_date date, theme text, teams int)
language sql stable security definer set search_path = public as $$
  select e.id, e.event_date, e.theme,
         (select count(*) from scores s where s.event_id = e.id)::int
  from events e
  where e.counts_for_leaderboard and e.status = 'completed'
    and exists (select 1 from scores s where s.event_id = e.id)
  order by e.event_date desc, e.start_slot desc
  limit least(greatest(p_limit, 1), 100);
$$;

create or replace function public.get_seasons()
returns table (name text, starts_on date)
language sql stable security definer set search_path = public as $$
  select name, starts_on from seasons order by starts_on desc;
$$;

grant execute on function
  public.get_event_standings(uuid, date),
  public.get_leaderboard(date),
  public.get_team_history(uuid, date),
  public.get_team_profile(uuid),
  public.get_recent_events(int),
  public.get_seasons()
to anon, authenticated;

-- ---------- Admin analytics (admins only) ----------
-- New players per night = users whose signup date (Central time) matches the event date.

create or replace view public.event_stats as
select e.id, e.event_date, e.theme, e.format, e.start_slot, e.has_drag,
       e.ticketed, e.sold_out, e.counts_for_leaderboard, e.status,
       (select count(*) from public.scores s where s.event_id = e.id) as teams,
       e.headcount, e.headcount_estimated,
       (select count(*) from public.users u
         where (u.created_at at time zone 'America/Chicago')::date = e.event_date) as new_players
from public.events e
where public.is_admin();

create or replace view public.theme_stats as
select min(btrim(e.theme)) as theme,
       count(*)            as events,
       round(avg(t.teams), 1) as avg_teams,
       max(t.teams)        as max_teams
from public.events e
join lateral (select count(*) as teams from public.scores s where s.event_id = e.id) t on true
where public.is_admin() and e.theme is not null and e.status = 'completed'
group by lower(btrim(e.theme));

create or replace view public.format_stats as
select e.format, e.has_drag,
       count(*)            as events,
       round(avg(t.teams), 1) as avg_teams
from public.events e
join lateral (select count(*) as teams from public.scores s where s.event_id = e.id) t on true
where public.is_admin() and e.status = 'completed'
group by e.format, e.has_drag;

revoke all on public.event_stats, public.theme_stats, public.format_stats from anon;
grant select on public.event_stats, public.theme_stats, public.format_stats to authenticated;

-- ---------- QR tokens ----------

create or replace function public.mint_daily_token()
returns text language plpgsql security definer set search_path = public as $$
declare tok text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
begin
  insert into signup_tokens (token, expires_at) values (tok, now() + interval '24 hours');
  return tok;
end $$;
revoke execute on function public.mint_daily_token() from public, anon, authenticated;

-- Lets an admin make a fresh token on demand (e.g. QR code leaked)
create or replace function public.admin_mint_token(p_hours int default 24)
returns text language plpgsql security definer set search_path = public as $$
declare tok text := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  -- invalidate every other live token so the old QR code stops working
  update signup_tokens set expires_at = now() where expires_at > now();
  insert into signup_tokens (token, expires_at)
    values (tok, now() + make_interval(hours => least(greatest(p_hours, 1), 72)));
  return tok;
end $$;
revoke execute on function public.admin_mint_token(int) from public, anon;
grant execute on function public.admin_mint_token(int) to authenticated;

-- ---------- Scheduled cleanup ----------

create or replace function public.run_cleanup()
returns void language plpgsql security definer set search_path = public as $$
begin
  delete from signup_tokens where expires_at < now() - interval '2 days';
  delete from rate_limits   where window_start < now() - interval '2 days';
  update events set rename_open = false
   where rename_open and rename_closes_at < now();
end $$;
revoke execute on function public.run_cleanup() from public, anon, authenticated;

-- pg_cron ships with Supabase. If the next line errors, enable it under
-- Database > Extensions (search "pg_cron") and run this file again.
create extension if not exists pg_cron with schema pg_catalog;

-- New QR token every day at 10:00 UTC (5 am Central), valid 24 hours,
-- so it is always fresh for that evening and stale by the next morning.
select cron.schedule('mint-daily-token', '0 10 * * *', $$select public.mint_daily_token()$$);
-- Hourly housekeeping
select cron.schedule('hourly-cleanup', '15 * * * *', $$select public.run_cleanup()$$);

-- Make sure there is a token right now
select public.mint_daily_token();
