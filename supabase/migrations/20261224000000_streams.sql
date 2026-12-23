-- Live streams. LiveKit knows whether a host is on air; this table holds who hosts what, and where.
begin;

create table public.streams (
  id uuid primary key default gen_random_uuid(),
  server_id uuid not null references public.servers (id) on delete cascade,
  host_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null check (btrim(title) <> '' and char_length(title) <= 100),
  started_at timestamptz not null default now(),
  -- Set when the host stops. Stays null if they only vanish, until they next go live.
  ended_at timestamptz
);
create index streams_open_by_server on public.streams (server_id) where ended_at is null;
create unique index streams_one_open_per_host on public.streams (host_id) where ended_at is null;

alter table public.streams enable row level security;
revoke all on public.streams from anon, authenticated;
grant select, insert (server_id, title), update (ended_at) on public.streams to authenticated;

create policy "members read streams" on public.streams for select to authenticated
  using (server_id in (select private.my_server_ids()));
create policy "members go live" on public.streams for insert to authenticated
  with check (host_id = (select auth.uid()) and server_id in (select private.my_server_ids()));
create policy "hosts end their streams" on public.streams for update to authenticated
  using (host_id = (select auth.uid())) with check (host_id = (select auth.uid()));

commit;
