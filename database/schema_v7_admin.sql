-- ============================================================
-- Schema v7: admin functions (score import, undo, matching, QR token)
-- Run after schema_v6_unranked.sql.
-- Every function checks is_admin() itself, so only people listed in
-- the admins table can use them even though they are granted to "authenticated".
-- ============================================================

-- ---------- Support for undo ----------

-- Remember which teams an upload created, so undo can remove the ones nobody has joined
alter table public.upload_batches
  add column if not exists created_team_ids uuid[] not null default '{}';

-- An undone event is marked 'cancelled' (kept for the record) instead of deleted, so
-- the same date and time slot can be uploaded again after an undo.
drop index if exists public.events_date_slot_unique;
create unique index events_date_slot_unique
  on public.events (event_date, start_slot) where status <> 'cancelled';

-- ---------- Today's QR code token ----------
-- Returns the newest live token, creating one if none is live.
create or replace function public.admin_get_token()
returns table (token text, expires_at timestamptz)
language plpgsql security definer set search_path = public as $$
declare
  v_token text;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  select st.token into v_token
    from signup_tokens st
   where st.expires_at > now()
   order by st.created_at desc limit 1;
  if v_token is null then
    v_token := public.mint_daily_token();
  end if;
  return query
    select st.token, st.expires_at from signup_tokens st where st.token = v_token;
end $$;

-- ---------- Matching score-sheet names to teams ----------

-- Exact matches (ignoring case, spacing, punctuation) against every current AND former name.
-- idx is the 1-based position of the name in p_names.
create or replace function public.admin_match_names(p_names text[])
returns table (idx int, team_id uuid, team_name text)
language sql stable security definer set search_path = public as $$
  select i.ord::int, n.team_id, cur.name
  from unnest(p_names) with ordinality as i(nm, ord)
  join team_names n   on n.name_key = public.normalize_name(i.nm) and n.purged_at is null
  join team_names cur on cur.team_id = n.team_id and cur.is_current
  where public.is_admin();
$$;

-- Every un-purged name, so the page can suggest "did you mean...?" for typos
create or replace function public.admin_list_team_names()
returns table (team_id uuid, name text, is_current boolean, current_name text)
language sql stable security definer set search_path = public as $$
  select n.team_id, n.name, n.is_current, cur.name
  from team_names n
  join team_names cur on cur.team_id = n.team_id and cur.is_current
  where n.purged_at is null and public.is_admin()
  order by cur.name, n.is_current desc;
$$;

-- ---------- Import one night's scores (all or nothing) ----------
-- p_event: {event_date, theme, format, start_slot, has_drag, performer, host, ticketed,
--           sold_out, headcount, headcount_estimated, counts_for_leaderboard, notes}
-- p_rows:  [{team_id: "uuid" | null, new_name: "text" | null, points: 12}, ...]
--          team_id given  -> score goes to that team
--          team_id null   -> a new unclaimed team called new_name is created
create or replace function public.admin_import_event(p_event jsonb, p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_event_id uuid;
  v_batch_id uuid;
  v_row      jsonb;
  v_team_id  uuid;
  v_name     text;
  v_created  uuid[] := '{}';
  v_count    int := 0;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception 'There are no scores to save.';
  end if;

  begin
    insert into events (event_date, theme, format, start_slot, has_drag, performer, host,
                        ticketed, sold_out, headcount, headcount_estimated,
                        counts_for_leaderboard, notes)
    values (
      (p_event->>'event_date')::date,
      nullif(btrim(p_event->>'theme'), ''),
      coalesce(nullif(p_event->>'format', ''), 'regular'),
      coalesce(nullif(p_event->>'start_slot', ''), 'main'),
      coalesce((p_event->>'has_drag')::boolean, false),
      nullif(btrim(p_event->>'performer'), ''),
      nullif(btrim(p_event->>'host'), ''),
      coalesce((p_event->>'ticketed')::boolean, false),
      coalesce((p_event->>'sold_out')::boolean, false),
      nullif(p_event->>'headcount', '')::int,
      coalesce((p_event->>'headcount_estimated')::boolean, false),
      (p_event->>'counts_for_leaderboard')::boolean,
      nullif(btrim(p_event->>'notes'), '')
    ) returning id into v_event_id;
  exception when unique_violation then
    raise exception 'event_exists: there is already an event on % in that time slot. Undo it first if you want to upload again.',
      p_event->>'event_date';
  end;

  insert into upload_batches (event_id, uploaded_by, row_count)
  values (v_event_id, auth.uid(), 0)
  returning id into v_batch_id;

  for v_row in select * from jsonb_array_elements(p_rows) loop
    v_team_id := nullif(v_row->>'team_id', '')::uuid;

    if v_team_id is null then
      v_name := btrim(v_row->>'new_name');
      if v_name is null or v_name = '' then
        raise exception 'A row has neither a team nor a name for a new team.';
      end if;
      begin
        insert into teams (is_claimed) values (false) returning id into v_team_id;
        insert into team_names (team_id, name) values (v_team_id, v_name);
      exception
        when unique_violation then
          raise exception 'name_taken: "%" already exists, maybe under a similar spelling. Match it to that team instead.', v_name;
        when check_violation then
          raise exception 'bad_name: "%" is not an allowed team name (1 to 50 characters, no hidden characters).', v_name;
      end;
      v_created := v_created || v_team_id;
    end if;

    begin
      insert into scores (event_id, team_id, batch_id, points)
      values (v_event_id, v_team_id, v_batch_id, (v_row->>'points')::int);
    exception when unique_violation then
      raise exception 'duplicate_team: the same team appears twice in this upload.';
    end;
    v_count := v_count + 1;
  end loop;

  update upload_batches
     set row_count = v_count, created_team_ids = v_created
   where id = v_batch_id;

  return jsonb_build_object(
    'event_id', v_event_id,
    'batch_id', v_batch_id,
    'teams', v_count,
    'created_teams', coalesce(array_length(v_created, 1), 0)
  );
end $$;

-- ---------- Undo an upload ----------
-- Removes its scores, removes teams it created that nobody has joined, and marks the event cancelled.
create or replace function public.admin_undo_batch(p_batch_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_batch         upload_batches%rowtype;
  v_scores        int;
  v_teams_removed int;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;

  select * into v_batch from upload_batches where id = p_batch_id;
  if v_batch.id is null then raise exception 'That upload was not found.'; end if;
  if v_batch.undone_at is not null then raise exception 'That upload was already undone.'; end if;

  delete from scores where batch_id = p_batch_id;
  get diagnostics v_scores = row_count;

  delete from teams t
   where t.id = any (v_batch.created_team_ids)
     and not exists (select 1 from users u  where u.team_id = t.id)
     and not exists (select 1 from scores s where s.team_id = t.id);
  get diagnostics v_teams_removed = row_count;

  update upload_batches set undone_at = now() where id = p_batch_id;
  update events set status = 'cancelled', rename_open = false where id = v_batch.event_id;

  return jsonb_build_object('scores_removed', v_scores, 'teams_removed', v_teams_removed);
end $$;

-- ---------- Upload history ----------
create or replace function public.admin_recent_batches(p_limit int default 15)
returns table (
  batch_id   uuid,
  event_id   uuid,
  event_date date,
  theme      text,
  format     text,
  teams      int,
  created_at timestamptz,
  undone_at  timestamptz
)
language sql stable security definer set search_path = public as $$
  select b.id, e.id, e.event_date, e.theme, e.format, b.row_count, b.created_at, b.undone_at
  from upload_batches b
  join events e on e.id = b.event_id
  where public.is_admin()
  order by b.created_at desc
  limit least(greatest(p_limit, 1), 100);
$$;

-- ---------- Access ----------
revoke execute on function
  public.admin_get_token(),
  public.admin_match_names(text[]),
  public.admin_list_team_names(),
  public.admin_import_event(jsonb, jsonb),
  public.admin_undo_batch(uuid),
  public.admin_recent_batches(int)
from public, anon;

grant execute on function
  public.admin_get_token(),
  public.admin_match_names(text[]),
  public.admin_list_team_names(),
  public.admin_import_event(jsonb, jsonb),
  public.admin_undo_batch(uuid),
  public.admin_recent_batches(int)
to authenticated;
