-- Moderation: moderators, kicks, bans, message deletion and reports.
-- The owner is servers.owner_id; moderators are flagged on their membership.
begin;

alter table public.members add column is_moderator boolean not null default false;

create table public.bans (
  server_id uuid not null references public.servers (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (server_id, user_id)
);
create index bans_user_id on public.bans (user_id);

-- Keeps a copy of what was reported, so deleting the original does not hide it from moderators.
create table public.reports (
  id bigint generated always as identity primary key,
  server_id uuid not null references public.servers (id) on delete cascade,
  reporter_id uuid references public.profiles (id) on delete set null,
  subject_id uuid references public.profiles (id) on delete set null,
  message_id bigint references public.messages (id) on delete set null,
  stream_id uuid references public.streams (id) on delete set null,
  subject_name text not null,
  content text not null,
  reason text not null check (btrim(reason) <> '' and char_length(reason) <= 500),
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (reporter_id, message_id),
  unique (reporter_id, stream_id)
);
create index reports_open_by_server on public.reports (server_id, id) where resolved_at is null;
create index reports_message_id on public.reports (message_id);
create index reports_stream_id on public.reports (stream_id);

create function private.my_moderated_server_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select id from public.servers where owner_id = auth.uid()
  union
  select server_id from public.members where user_id = auth.uid() and is_moderator
$$;

-- 3 owner, 2 moderator, 1 member, 0 anyone else.
create function private.rank_in(target_server uuid, target_user uuid) returns integer
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.servers where id = target_server and owner_id = target_user) then 3
    else coalesce((select case when is_moderator then 2 else 1 end from public.members
                   where server_id = target_server and user_id = target_user), 0)
  end
$$;

-- Ends the member's own streams, then lists every stream they may still be connected to.
create function private.drop_member(target_server uuid, target_user uuid)
returns table (stream_id uuid, hosted boolean)
language plpgsql security definer set search_path = '' as $$
begin
  delete from public.members m where m.server_id = target_server and m.user_id = target_user;
  return query update public.streams s set ended_at = now()
    where s.server_id = target_server and s.host_id = target_user and s.ended_at is null
    returning s.id, true;
  return query select s.id, false from public.streams s
    where s.server_id = target_server and s.ended_at is null;
end $$;

revoke execute on function private.my_moderated_server_ids(), private.rank_in(uuid, uuid),
  private.drop_member(uuid, uuid) from public;
grant execute on function private.my_moderated_server_ids() to authenticated;

alter table public.bans enable row level security;
alter table public.reports enable row level security;
revoke all on public.bans, public.reports from anon, authenticated;
grant select, delete on public.bans to authenticated;
grant select, update (resolved_at) on public.reports to authenticated;
grant delete on public.messages to authenticated;

create policy "moderators read bans" on public.bans for select to authenticated
  using (server_id in (select private.my_moderated_server_ids()));
create policy "moderators lift bans" on public.bans for delete to authenticated
  using (server_id in (select private.my_moderated_server_ids()));
create policy "moderators read banned profiles" on public.profiles for select to authenticated
  using (id in (select user_id from public.bans));
create policy "moderators read reports" on public.reports for select to authenticated
  using (server_id in (select private.my_moderated_server_ids()));
create policy "moderators resolve reports" on public.reports for update to authenticated
  using (server_id in (select private.my_moderated_server_ids()))
  with check (server_id in (select private.my_moderated_server_ids()));
create policy "authors and moderators delete messages" on public.messages for delete to authenticated
  using (
    channel_id in (select id from public.channels)
    and (
      author_id = (select auth.uid())
      or channel_id in (select id from public.channels
                        where server_id in (select private.my_moderated_server_ids()))
    )
  );
create policy "moderators end streams" on public.streams for update to authenticated
  using (server_id in (select private.my_moderated_server_ids()))
  with check (server_id in (select private.my_moderated_server_ids()) and ended_at is not null);

-- Locks the server row, so a ban and a join by the same person cannot cross.
create or replace function public.join_server(code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
begin
  select id into target from public.servers where invite_code = code for share;
  if target is null then return null; end if;
  if exists (select 1 from public.bans where server_id = target and user_id = auth.uid()) then
    raise exception 'banned' using errcode = 'CB001';
  end if;
  insert into public.members (server_id, user_id) values (target, auth.uid())
    on conflict do nothing;
  return (select id from public.channels where server_id = target order by created_at limit 1);
end $$;

-- Kicks, or bans, someone ranked below the caller. A ban also works on people who already left.
create function public.remove_member(target_server uuid, target_user uuid, ban boolean)
returns table (stream_id uuid, hosted boolean)
language plpgsql security definer set search_path = '' as $$
declare
  my_rank integer;
begin
  perform 1 from public.servers where id = target_server for update;
  my_rank := private.rank_in(target_server, auth.uid());
  if my_rank < 2 or my_rank <= private.rank_in(target_server, target_user) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if ban then
    insert into public.bans (server_id, user_id) values (target_server, target_user)
      on conflict do nothing;
  end if;
  return query select * from private.drop_member(target_server, target_user);
end $$;

-- Returns false when that person is not a member.
create function public.set_moderator(target_server uuid, target_user uuid, moderator boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if private.rank_in(target_server, auth.uid()) <> 3 or target_user = auth.uid() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.members set is_moderator = moderator
    where server_id = target_server and user_id = target_user;
  return found;
end $$;

-- Both return false when the caller cannot see the thing they are reporting.
create function public.report_message(target_message bigint, report_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.messages m join public.channels c on c.id = m.channel_id
                 where m.id = target_message and c.server_id in (select private.my_server_ids())) then
    return false;
  end if;
  insert into public.reports (server_id, reporter_id, subject_id, message_id, subject_name, content, reason)
  select c.server_id, auth.uid(), m.author_id, m.id, coalesce(p.name, 'Former member'), m.body, btrim(report_reason)
  from public.messages m
  join public.channels c on c.id = m.channel_id
  left join public.profiles p on p.id = m.author_id
  where m.id = target_message
  on conflict do nothing;
  return true;
end $$;

create function public.report_stream(target_stream uuid, report_reason text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.streams s
                 where s.id = target_stream and s.server_id in (select private.my_server_ids())) then
    return false;
  end if;
  insert into public.reports (server_id, reporter_id, subject_id, stream_id, subject_name, content, reason)
  select s.server_id, auth.uid(), s.host_id, s.id, p.name, s.title, btrim(report_reason)
  from public.streams s join public.profiles p on p.id = s.host_id
  where s.id = target_stream
  on conflict do nothing;
  return true;
end $$;

revoke execute on function public.remove_member(uuid, uuid, boolean), public.set_moderator(uuid, uuid, boolean),
  public.report_message(bigint, text), public.report_stream(uuid, text) from public, anon;
grant execute on function public.remove_member(uuid, uuid, boolean), public.set_moderator(uuid, uuid, boolean),
  public.report_message(bigint, text), public.report_stream(uuid, text) to authenticated;

commit;
