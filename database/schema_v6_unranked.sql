-- Schema v6: public list of registered teams that have no points yet.
-- Run after schema_v5_unsubscribe.sql.
--
-- A team is "waiting" when it:
--   * signed up within the last p_days days (default 60), so abandoned sign-ups age out,
--   * still has at least one member (empty teams made by mistake are hidden), and
--   * has no points in any leaderboard-counting event yet.
-- Newest first. Only the current team name is returned.
create or replace function public.get_unranked_teams(p_days int default 60)
returns table (team_name text)
language sql stable security definer set search_path = public as $$
  select cur.name
  from teams t
  join team_names cur on cur.team_id = t.id and cur.is_current
  where t.created_at > now() - make_interval(days => least(greatest(p_days, 1), 365))
    and exists (select 1 from users u where u.team_id = t.id)
    and not exists (
      select 1
      from scores s
      join events e on e.id = s.event_id
      where s.team_id = t.id and e.counts_for_leaderboard and e.status = 'completed'
    )
  order by t.created_at desc
  limit 200;
$$;

grant execute on function public.get_unranked_teams(int) to anon, authenticated;
