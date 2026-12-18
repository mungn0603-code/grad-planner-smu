-- 다중 기기 저장 충돌 방지(원자적 낙관적 잠금, CAS):
-- account_state 행을 FOR UPDATE로 잠근 뒤 expected_at(마지막으로 읽은 updated_at)과 일치할 때만 갱신한다.
-- 충돌 시 덮어쓰지 않고 최신 data·updated_at을 단일 RPC 왕복으로 돌려준다.
create or replace function public.account_put_cas(
  p_user uuid,
  p_data jsonb,
  p_expected_at timestamptz default null,
  p_force boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = '' as $$
declare
  v_cur_data jsonb;
  v_cur_at timestamptz;
  v_new_at timestamptz;
begin
  select s.data, s.updated_at
    into v_cur_data, v_cur_at
    from public.account_state s
   where s.user_id = p_user
   for update;

  if found and not p_force and p_expected_at is not null and v_cur_at <> p_expected_at then
    return jsonb_build_object('ok', false, 'data', v_cur_data, 'at', v_cur_at);
  end if;

  insert into public.account_state (user_id, data, updated_at)
  values (p_user, p_data, now())
  on conflict (user_id) do update
    set data = excluded.data,
        updated_at = now()
  returning updated_at into v_new_at;

  return jsonb_build_object('ok', true, 'at', v_new_at);
end;
$$;

revoke execute on function public.account_put_cas(uuid, jsonb, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.account_put_cas(uuid, jsonb, timestamptz, boolean) to service_role;
