-- Leaving a server, and replacing its invite link.
begin;

-- Removes the caller and ends their live streams there. Returns the ended stream ids,
-- or null when the caller is not a member. The owner cannot leave: nobody could manage the server.
create function public.leave_server(target uuid) returns uuid[]
language plpgsql security definer set search_path = '' as $$
declare
  ended uuid[];
begin
  if exists (select from public.servers where id = target and owner_id = auth.uid()) then
    raise exception 'The owner cannot leave' using errcode = '42501';
  end if;
  delete from public.members where server_id = target and user_id = auth.uid();
  if not found then return null; end if;
  with closed as (
    update public.streams set ended_at = now()
    where server_id = target and host_id = auth.uid() and ended_at is null
    returning id
  )
  select coalesce(array_agg(id), '{}') into ended from closed;
  return ended;
end $$;

-- Returns the new code, or null when the caller is not the owner. The old code stops working.
create function public.reset_invite(target uuid) returns text
language sql security definer set search_path = '' as $$
  update public.servers set invite_code = replace(gen_random_uuid()::text, '-', '')
  where id = target and owner_id = auth.uid()
  returning invite_code
$$;

revoke execute on function public.leave_server(uuid), public.reset_invite(uuid) from public, anon;
grant execute on function public.leave_server(uuid), public.reset_invite(uuid) to authenticated;

commit;
