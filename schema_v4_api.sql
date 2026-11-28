-- ============================================================
-- Schema v4: API functions used by the Edge Functions
-- Run after schema.sql, schema_v2.sql, schema_v3_names.sql
-- All api_* functions are callable ONLY by the server (service_role).
-- ============================================================

-- ---------- Rate limiting ----------
-- Returns true if the caller is still within the limit.
create or replace function public.api_rate_limit(p_key text, p_max int, p_window_seconds int)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_start timestamptz;
  v_hits  int;
begin
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into rate_limits (key, window_start, hits) values (p_key, v_start, 1)
  on conflict (key, window_start) do update set hits = rate_limits.hits + 1
  returning hits into v_hits;
  return v_hits <= p_max;
end $$;

-- ---------- Signup: create a team, or claim an unclaimed one ----------
create or replace function public.api_signup(
  p_email_hmac text, p_email_ct text, p_contact_ok boolean, p_team_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user    users%rowtype;
  v_key     text := public.normalize_name(p_team_name);
  v_match   record;
  v_claim   uuid;
  v_team_id uuid;
begin
  -- Already registered with a team? Nothing to create.
  select * into v_user from users where email_hmac = p_email_hmac;
  if v_user.id is not null and v_user.team_id is not null then
    return jsonb_build_object('status', 'exists',
      'team_name', (select name from team_names where team_id = v_user.team_id and is_current));
  end if;

  -- Is the name taken (current or former, not purged)?
  select tn.team_id, tn.is_current, t.is_claimed into v_match
    from team_names tn join teams t on t.id = tn.team_id
   where tn.name_key = v_key and tn.purged_at is null;

  if v_match.team_id is not null then
    if v_match.is_current and not v_match.is_claimed then
      v_claim := v_match.team_id;      -- a team created from a CSV that nobody has claimed yet
    else
      return jsonb_build_object('status', 'name_taken');
    end if;
  end if;

  -- Create the user if needed
  if v_user.id is null then
    insert into users (email_hmac, email_ciphertext, contact_ok)
    values (p_email_hmac, p_email_ct, coalesce(p_contact_ok, false))
    on conflict (email_hmac) do nothing
    returning * into v_user;
    if v_user.id is null then
      select * into v_user from users where email_hmac = p_email_hmac;  -- lost a race; reuse
    end if;
  end if;

  if v_claim is not null then
    update teams set captain_user_id = v_user.id, is_claimed = true where id = v_claim;
    update team_names set name = p_team_name where team_id = v_claim and is_current;  -- adopt their formatting
    update users set team_id = v_claim where id = v_user.id;
    return jsonb_build_object('status', 'claimed', 'team_name', p_team_name);
  end if;

  insert into teams (captain_user_id, is_claimed) values (v_user.id, true) returning id into v_team_id;
  insert into team_names (team_id, name) values (v_team_id, p_team_name);
  update users set team_id = v_team_id where id = v_user.id;
  return jsonb_build_object('status', 'created', 'team_name', p_team_name);

exception when unique_violation then
  return jsonb_build_object('status', 'name_taken');
end $$;

-- ---------- Join: move (or add) a person into an existing team ----------
create or replace function public.api_join(
  p_email_hmac text, p_email_ct text, p_contact_ok boolean, p_team_name text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user      users%rowtype;
  v_target    uuid;
  v_old_team  uuid;
  v_captain   uuid;
  v_successor uuid;
  v_name      text;
begin
  -- Any name the team has used (and not purged) finds it
  select tn.team_id into v_target
    from team_names tn
   where tn.name_key = public.normalize_name(p_team_name) and tn.purged_at is null;
  if v_target is null then
    return jsonb_build_object('status', 'team_not_found');
  end if;

  select * into v_user from users where email_hmac = p_email_hmac;
  if v_user.id is null then
    insert into users (email_hmac, email_ciphertext, contact_ok)
    values (p_email_hmac, p_email_ct, coalesce(p_contact_ok, false))
    on conflict (email_hmac) do nothing
    returning * into v_user;
    if v_user.id is null then
      select * into v_user from users where email_hmac = p_email_hmac;
    end if;
  end if;

  select name into v_name from team_names where team_id = v_target and is_current;

  if v_user.team_id = v_target then
    return jsonb_build_object('status', 'already_member', 'team_name', v_name);
  end if;

  -- Leaving a team: if they were its captain, hand captaincy to the longest-standing member (or nobody)
  v_old_team := v_user.team_id;
  if v_old_team is not null then
    select captain_user_id into v_captain from teams where id = v_old_team;
    if v_captain = v_user.id then
      select u.id into v_successor from users u
       where u.team_id = v_old_team and u.id <> v_user.id
       order by u.created_at limit 1;
      update teams set captain_user_id = v_successor where id = v_old_team;
    end if;
  end if;

  update users set team_id = v_target where id = v_user.id;
  -- A team with no captain (emptied, or created from a CSV) is captained by its next joiner
  update teams set captain_user_id = v_user.id, is_claimed = true
   where id = v_target and captain_user_id is null;

  return jsonb_build_object('status', 'joined', 'team_name', v_name);
end $$;

-- ---------- Rename: captain only, one per event, while the window is open ----------
create or replace function public.api_rename(p_email_hmac text, p_new_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user  users%rowtype;
  v_team  teams%rowtype;
  v_cur   team_names%rowtype;
  v_key   text := public.normalize_name(p_new_name);
  v_event uuid;
  v_old   uuid;
begin
  select * into v_user from users where email_hmac = p_email_hmac;
  if v_user.id is null or v_user.team_id is null then
    return jsonb_build_object('status', 'not_found');
  end if;

  select * into v_team from teams where id = v_user.team_id;
  if v_team.captain_user_id is distinct from v_user.id then
    return jsonb_build_object('status', 'not_captain');
  end if;

  select * into v_cur from team_names where team_id = v_team.id and is_current;

  -- Same name apart from capitalization/punctuation/spacing: fix the formatting, no rename used
  if v_cur.name_key = v_key then
    if v_cur.name = p_new_name then
      return jsonb_build_object('status', 'unchanged', 'team_name', v_cur.name);
    end if;
    update team_names set name = p_new_name where id = v_cur.id;
    return jsonb_build_object('status', 'formatting_updated', 'team_name', p_new_name);
  end if;

  -- Newest counted event whose rename window is still open
  select e.id into v_event from events e
   where e.status = 'completed' and e.counts_for_leaderboard
     and e.rename_open and now() < e.rename_closes_at
   order by e.event_date desc, e.start_slot desc limit 1;
  if v_event is null then
    return jsonb_build_object('status', 'rename_closed');
  end if;

  if exists (select 1 from team_names where team_id = v_team.id and event_id = v_event) then
    return jsonb_build_object('status', 'already_renamed');
  end if;

  -- Going back to one of the team's own former names?
  select id into v_old from team_names
   where team_id = v_team.id and name_key = v_key and not is_current and purged_at is null;

  update team_names set is_current = false where id = v_cur.id;
  if v_old is not null then
    update team_names set is_current = true, name = p_new_name, event_id = v_event where id = v_old;
  else
    insert into team_names (team_id, name, event_id) values (v_team.id, p_new_name, v_event);
  end if;

  return jsonb_build_object('status', 'renamed', 'team_name', p_new_name);

exception when unique_violation then
  return jsonb_build_object('status', 'name_taken');
end $$;

-- ---------- Server-only access ----------
revoke execute on function
  public.api_rate_limit(text, int, int),
  public.api_signup(text, text, boolean, text),
  public.api_join(text, text, boolean, text),
  public.api_rename(text, text)
from public, anon, authenticated;

grant execute on function
  public.api_rate_limit(text, int, int),
  public.api_signup(text, text, boolean, text),
  public.api_join(text, text, boolean, text),
  public.api_rename(text, text)
to service_role;

-- ---------- Public: team search for the "join a team" box ----------
-- Matches current AND former (un-purged) names, but only ever returns the CURRENT name.
create or replace function public.search_teams(p_query text)
returns table (team_name text)
language sql stable security definer set search_path = public as $$
  select distinct cur.name
  from team_names n
  join team_names cur on cur.team_id = n.team_id and cur.is_current
  where char_length(btrim(p_query)) >= 2
    and n.purged_at is null
    and n.name ilike '%' || replace(replace(replace(btrim(p_query), '\', '\\'), '%', '\%'), '_', '\_') || '%'
  order by 1
  limit 8;
$$;

grant execute on function public.search_teams(text) to anon, authenticated;
