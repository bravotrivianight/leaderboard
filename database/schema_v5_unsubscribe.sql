-- Schema v5: unsubscribe support. Run after schema_v4_api.sql.
create or replace function public.api_unsubscribe(p_email_hmac text)
returns void language sql security definer set search_path = public as $$
  update users
     set contact_ok = false, unsubscribed_at = now()
   where email_hmac = p_email_hmac;
$$;

revoke execute on function public.api_unsubscribe(text) from public, anon, authenticated;
grant  execute on function public.api_unsubscribe(text) to service_role;
