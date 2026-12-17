-- Require the new receipt storage as well as the previous withdrawal protections.
create function public.consent_readiness_v4() returns text
language plpgsql stable set search_path = '' as $$
begin
  perform public.withdrawal_readiness_v1();
  if not exists (
    select 1 from pg_catalog.pg_class
    where oid = 'public.consent_history'::regclass and relrowsecurity
  ) or has_table_privilege('anon', 'public.consent_history', 'SELECT, INSERT, UPDATE, DELETE')
    or has_table_privilege('authenticated', 'public.consent_history', 'SELECT, INSERT, UPDATE, DELETE')
    or position('2026-12-18-v4' in pg_get_functiondef(
        'public.record_attempt_consent_v2(text,text,timestamptz)'::regprocedure
    )) = 0 then
    raise exception 'consent history or renewal is not ready';
  end if;
  return 'sadino-consent-v4';
end;
$$;
revoke all on function public.consent_readiness_v4() from public, anon, authenticated;
grant execute on function public.consent_readiness_v4() to service_role;
notify pgrst, 'reload schema';
