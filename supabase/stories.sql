-- Run this in Supabase Dashboard -> SQL Editor to create the public.stories table
-- with image/video URL, caption, audio, duration, RLS policies, and Realtime updates.

create table if not exists public.stories (
  id text primary key,
  "authorId" text not null,
  "authorUsername" text not null default '',
  "authorDisplayName" text not null default '',
  "authorAvatarUrl" text not null default '',
  "authorIsGoldenStar" boolean not null default false,
  "storyType" text not null default 'photo',
  caption text not null default '',
  "textContent" text not null default '',
  "mediaUrl" text not null default '',
  "mediaType" text not null default 'image',
  "audioTrack" text not null default '',
  "audioUrl" text not null default '',
  "durationSeconds" integer not null default 15,
  "bgTheme" text not null default 'obsidian',
  "pollQuestion" text not null default '',
  "pollOptions" jsonb not null default '[]'::jsonb,
  "closeFriendsOnly" boolean not null default false,
  "viewersCount" integer not null default 0,
  "likesCount" integer not null default 0,
  "expiresAt" text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists idx_stories_created_at
  on public.stories (created_at desc);

alter table public.stories enable row level security;

drop policy if exists "Public read stories" on public.stories;
create policy "Public read stories"
  on public.stories
  for select
  using (true);

drop policy if exists "Authenticated insert own story" on public.stories;
create policy "Authenticated insert own story"
  on public.stories
  for insert
  to authenticated
  with check (
    "authorId" = auth.uid()::text
    or public.is_starkar_admin()
  );

drop policy if exists "Authenticated update stories" on public.stories;
create policy "Authenticated update stories"
  on public.stories
  for update
  to authenticated
  using (auth.role() = 'authenticated')
  with check (auth.role() = 'authenticated');

drop policy if exists "Authenticated delete own story" on public.stories;
create policy "Authenticated delete own story"
  on public.stories
  for delete
  to authenticated
  using (
    "authorId" = auth.uid()::text
    or public.is_starkar_admin()
  );

do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'stories'
  ) then
    alter publication supabase_realtime add table public.stories;
  end if;
end;
$$;
