-- STARKAR: Real-Time Online Status on public.profiles (is_online, last_seen)
-- Safe & idempotent: does not modify any Auth / Login / Signup records.

-- 1. Ensure is_online and last_seen columns exist on public.profiles
alter table if exists public.profiles
  add column if not exists is_online boolean not null default false,
  add column if not exists last_seen timestamptz;

create index if not exists idx_profiles_online_last_seen
  on public.profiles (is_online, last_seen desc);

-- 2. Enable Supabase Realtime updates for public.profiles
do $$
begin
  if exists (
    select 1
    from information_schema.tables
    where table_schema = 'public'
      and table_name = 'profiles'
      and table_type = 'BASE TABLE'
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profiles'
  ) then
    alter publication supabase_realtime add table public.profiles;
  end if;
end;
$$;

-- 3. Reset any stale online flags older than 2 minutes
update public.profiles
set is_online = false
where is_online = true
  and (last_seen is null or last_seen < now() - interval '2 minutes');
