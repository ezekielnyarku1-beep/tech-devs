-- Community chat: servers, members, channels and messages.
-- Row level security is the authority on who can read and write what.
begin;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80)
);

create table public.servers (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> '' and char_length(name) <= 60),
  owner_id uuid references public.profiles (id) on delete set null,
  invite_code text not null unique default replace(gen_random_uuid()::text, '-', ''),
  created_at timestamptz not null default now()
);

create table public.members (
  server_id uuid not null references public.servers (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (server_id, user_id)
);
create index members_user_id on public.members (user_id);

create table public.channels (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references public.servers (id) on delete cascade,
  name text not null check (name ~ '^\S{1,40}$'),
  created_at timestamptz not null default now(),
  unique (server_id, name)
);

create table public.messages (
  id bigint generated always as identity primary key,
  channel_id uuid not null references public.channels (id) on delete cascade,
  author_id uuid default auth.uid() references public.profiles (id) on delete set null,
  body text not null check (btrim(body) <> '' and char_length(body) <= 2000),
  created_at timestamptz not null default now()
);
create index messages_channel_id on public.messages (channel_id, id desc);

-- Not exposed through the Supabase API.
create schema private;
grant usage on schema private to authenticated;

-- Every account gets a profile. The email is never used as a public name.
create function private.create_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.profiles (id, name)
  values (new.id, coalesce(nullif(left(btrim(new.raw_user_meta_data ->> 'name'), 80), ''), 'Member'));
  return new;
end $$;
revoke execute on function private.create_profile() from public;

create trigger create_profile after insert on auth.users
  for each row execute function private.create_profile();

insert into public.profiles (id, name)
select id, coalesce(nullif(left(btrim(raw_user_meta_data ->> 'name'), 80), ''), 'Member')
from auth.users;

-- Security definer, so the policy on members can use it without recursing into itself.
create function private.my_server_ids() returns setof uuid
language sql stable security definer set search_path = '' as $$
  select server_id from public.members where user_id = auth.uid()
$$;
revoke execute on function private.my_server_ids() from public;
grant execute on function private.my_server_ids() to authenticated;

alter table public.profiles enable row level security;
alter table public.servers enable row level security;
alter table public.members enable row level security;
alter table public.channels enable row level security;
alter table public.messages enable row level security;

revoke all on public.profiles, public.servers, public.members, public.channels, public.messages
  from anon, authenticated;
grant select on public.profiles, public.servers, public.members, public.channels, public.messages
  to authenticated;
grant insert (server_id, name) on public.channels to authenticated;
grant insert (channel_id, body) on public.messages to authenticated;

create policy "members read their servers" on public.servers for select to authenticated
  using (id in (select private.my_server_ids()));
create policy "members read fellow members" on public.members for select to authenticated
  using (server_id in (select private.my_server_ids()));
create policy "members read fellow profiles" on public.profiles for select to authenticated
  using (id = (select auth.uid()) or id in (select user_id from public.members));
create policy "members read channels" on public.channels for select to authenticated
  using (server_id in (select private.my_server_ids()));
create policy "owners create channels" on public.channels for insert to authenticated
  with check (server_id in (select id from public.servers where owner_id = (select auth.uid())));
create policy "members read messages" on public.messages for select to authenticated
  using (channel_id in (select id from public.channels));
create policy "members send messages" on public.messages for insert to authenticated
  with check (author_id = (select auth.uid()) and channel_id in (select id from public.channels));

-- Creates the server, its owner's membership and a first channel together. Returns the channel id.
create function public.create_server(server_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  new_server uuid;
  new_channel uuid;
begin
  insert into public.servers (name, owner_id) values (btrim(server_name), auth.uid())
    returning id into new_server;
  insert into public.members (server_id, user_id) values (new_server, auth.uid());
  insert into public.channels (server_id, name) values (new_server, 'general')
    returning id into new_channel;
  return new_channel;
end $$;

-- Returns the server's first channel id, or null when the invite code is unknown.
create function public.join_server(code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  target uuid;
begin
  select id into target from public.servers where invite_code = code;
  if target is null then return null; end if;
  insert into public.members (server_id, user_id) values (target, auth.uid())
    on conflict do nothing;
  return (select id from public.channels where server_id = target order by created_at limit 1);
end $$;

revoke execute on function public.create_server(text), public.join_server(text) from public, anon;
grant execute on function public.create_server(text), public.join_server(text) to authenticated;

commit;
