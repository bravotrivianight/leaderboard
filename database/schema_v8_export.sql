-- ============================================================
-- Schema v8: encrypted email export (admin only) + paging fix
-- Run after schema_v7_admin.sql.
-- ============================================================

-- ---------- Who exported the list, and when (a simple audit trail) ----------
create table if not exists public.export_log (
  id          uuid primary key default gen_random_uuid(),
  admin_id    uuid references auth.users(id) on delete set null,
  exported_at timestamptz not null default now(),
  row_count   int not null
);

alter table public.export_log enable row level security;
revoke all on public.export_log from anon;
drop policy if exists "admin full access" on public.export_log;
create policy "admin full access" on public.export_log for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

-- ---------- Numbers shown on the Emails tab ----------
create or replace function public.admin_contact_counts()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_counts jsonb;
  v_last   jsonb;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;

  select jsonb_build_object(
           'players',      count(*),
           'contactable',  count(*) filter (where contact_ok and unsubscribed_at is null),
           'unsubscribed', count(*) filter (where unsubscribed_at is not null)
         )
    into v_counts
    from users;

  select jsonb_build_object(
           'last_export_at',   l.exported_at,
           'last_export_by',   au.email,
           'last_export_rows', l.row_count
         )
    into v_last
    from export_log l
    left join auth.users au on au.id = l.admin_id
   order by l.exported_at desc
   limit 1;

  return v_counts || coalesce(v_last, '{}'::jsonb);
end $$;

-- ---------- The export itself ----------
-- Only people who ticked the email box AND have not unsubscribed.
-- Returns ONE json value (an array), not a table, because the API cuts table results off at 1,000 rows.
-- The ciphertexts can only be opened with the private key that lives offline.
create or replace function public.admin_export_contacts()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_result jsonb;
begin
  if not public.is_admin() then raise exception 'admins only'; end if;

  select coalesce(
           jsonb_agg(
             jsonb_build_object(
               'ciphertext', u.email_ciphertext,
               'team',       cur.name,
               'signed_up',  (u.created_at at time zone 'America/Chicago')::date
             ) order by u.created_at
           ),
           '[]'::jsonb)
    into v_result
    from users u
    left join team_names cur on cur.team_id = u.team_id and cur.is_current
   where u.contact_ok and u.unsubscribed_at is null;

  insert into export_log (admin_id, row_count) values (auth.uid(), jsonb_array_length(v_result));
  return v_result;
end $$;

-- ---------- Stable order, so the page can fetch every 1,000-row page without gaps or repeats ----------
create or replace function public.admin_list_team_names()
returns table (team_id uuid, name text, is_current boolean, current_name text)
language sql stable security definer set search_path = public as $$
  select n.team_id, n.name, n.is_current, cur.name
  from team_names n
  join team_names cur on cur.team_id = n.team_id and cur.is_current
  where n.purged_at is null and public.is_admin()
  order by cur.name, n.is_current desc, n.name;
$$;

-- ---------- Access ----------
revoke execute on function
  public.admin_contact_counts(),
  public.admin_export_contacts()
from public, anon;

grant execute on function
  public.admin_contact_counts(),
  public.admin_export_contacts()
to authenticated;
