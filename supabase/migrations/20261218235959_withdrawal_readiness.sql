-- Keep the prior build's readiness contract intact during rollout.
create function public.withdrawal_readiness_v1() returns text
language plpgsql stable set search_path = '' as $$
declare
  signature text;
begin
  perform public.allocation_readiness_v2();
  foreach signature in array array[
    'public.withdrawal_reference(text)',
    'public.preview_withdrawal(text,text)',
    'public.confirm_withdrawal(text,text)'
  ] loop
    if not has_function_privilege('service_role', signature, 'EXECUTE')
       or has_function_privilege('anon', signature, 'EXECUTE')
       or has_function_privilege('authenticated', signature, 'EXECUTE') then
      raise exception 'withdrawal permissions are not ready';
    end if;
  end loop;
  return 'sadino-withdrawal-v1';
end;
$$;
revoke all on function public.withdrawal_readiness_v1() from public, anon, authenticated;
grant execute on function public.withdrawal_readiness_v1() to service_role;
notify pgrst, 'reload schema';
