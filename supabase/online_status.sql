-- STARKAR: Real-Time Online Status Columns (is_online, last_seen)
-- Run this once in Supabase Dashboard -> SQL Editor.
-- Safe & idempotent: does not delete or modify any Auth / Login / Signup records.

-- 1. Add is_online and last_seen columns to public.profiles
alter table if exists public.profiles
  add column if not exists is_online boolean not null default false,
  add column if not exists last_seen timestamptz;

create index if not exists idx_profiles_online_last_seen
  on public.profiles (is_online, last_seen desc);

-- 2. If a base table named public.users exists in your project, add columns there too
do $$
begin
  if exists (
    select 1
    from information_schema.tables
    where table_schema = 'public'
      and table_name = 'users'
      and table_type = 'BASE TABLE'
  ) then
    alter table public.users
      add column if not exists is_online boolean not null default false,
      add column if not exists last_seen timestamptz;
  end if;
end;
$$;

-- 3. Enable Supabase Realtime updates for public.profiles and public.app_documents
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

-- 4. Reset any stale online flags older than 2 minutes
update public.profiles
set is_online = false
where is_online = true
  and (last_seen is null or last_seen < now() - interval '2 minutes');
