-- STARKAR Supabase Postgres Schema (Data & URLs ONLY — NEVER store files in Supabase Storage)
-- Run this once in your Supabase Project -> SQL Editor.

create table if not exists public.app_documents (
  collection text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  owner_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (collection, id)
);

create index if not exists idx_app_documents_collection_created
  on public.app_documents (collection, created_at desc);

create index if not exists idx_app_documents_collection_updated
  on public.app_documents (collection, updated_at desc);

create index if not exists idx_app_documents_owner
  on public.app_documents (owner_id);

create index if not exists idx_app_documents_data_gin
  on public.app_documents using gin (data);

-- Auto-update updated_at on every row change
create or replace function public.set_app_documents_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_app_documents_updated_at on public.app_documents;
create trigger trg_app_documents_updated_at
  before update on public.app_documents
  for each row execute function public.set_app_documents_updated_at();

-- Enable Realtime broadcasts for instant feed, chat, likes, notifications & audio updates
do $$
begin
  if not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'app_documents'
  ) then
    alter publication supabase_realtime add table public.app_documents;
  end if;
end;
$$;

-- Helper: check if current JWT email is an admin
create or replace function public.is_starkar_admin()
returns boolean
language sql
stable
as $$
  select lower(coalesce(auth.jwt() ->> 'email', '')) in (
    'mdsalikanwar2001@gmail.com',
    'aakif70700@gmail.com'
  );
$$;

-- Row Level Security (strict, zero anonymous writes)
alter table public.app_documents enable row level security;

drop policy if exists "Public read for public collections" on public.app_documents;
create policy "Public read for public collections"
  on public.app_documents
  for select
  using (
    collection in (
      'profiles',
      'users',
      'posts',
      'reels',
      'stories',
      'audio_tracks',
      'chat_themes',
      'subscription_plans',
      'app_settings',
      'follows'
    )
    or collection like 'posts/%'
    or collection like 'reels/%'
    or collection like 'stories/%'
    or (
      auth.role() = 'authenticated'
      and (
        collection not in ('users_private', 'admins')
        or owner_id = auth.uid()::text
        or id = auth.uid()::text
        or public.is_starkar_admin()
      )
    )
  );

drop policy if exists "Authenticated insert own or admin" on public.app_documents;
create policy "Authenticated insert own or admin"
  on public.app_documents
  for insert
  with check (
    auth.role() = 'authenticated'
    and (
      public.is_starkar_admin()
      or owner_id is null
      or owner_id = auth.uid()::text
      or collection like 'posts/%'
      or collection like 'reels/%'
      or collection like 'stories/%'
      or collection like 'conversations%'
      or collection like 'notifications%'
      or collection like 'world_rooms%'
      or collection in (
        'follows',
        'presence',
        'profile_views',
        'world_requests',
        'reports',
        'transactions',
        'monetization_requests',
        'golden_star_applications'
      )
    )
  );

drop policy if exists "Authenticated update own or admin" on public.app_documents;
create policy "Authenticated update own or admin"
  on public.app_documents
  for update
  using (
    auth.role() = 'authenticated'
    and (
      public.is_starkar_admin()
      or owner_id is null
      or owner_id = auth.uid()::text
      or collection in ('posts', 'reels', 'stories', 'profiles', 'users', 'follows', 'conversations', 'notifications', 'presence', 'profile_views', 'world_requests', 'world_rooms')
      or collection like 'posts/%'
      or collection like 'reels/%'
      or collection like 'stories/%'
      or collection like 'conversations/%'
      or collection like 'world_rooms/%'
    )
  )
  with check (
    auth.role() = 'authenticated'
  );

drop policy if exists "Authenticated delete own or admin" on public.app_documents;
create policy "Authenticated delete own or admin"
  on public.app_documents
  for delete
  using (
    auth.role() = 'authenticated'
    and (
      public.is_starkar_admin()
      or owner_id = auth.uid()::text
      or collection like 'posts/%'
      or collection like 'reels/%'
      or collection like 'stories/%'
      or collection like 'conversations/%'
      or collection like 'world_rooms/%'
      or collection in ('follows', 'notifications', 'presence', 'world_requests', 'world_rooms')
    )
  );

-- Convenient read views so URLs and metadata are easy to inspect in Supabase Table Editor
create or replace view public.audio_tracks_view as
select
  id,
  data ->> 'title' as title,
  data ->> 'artist' as artist,
  data ->> 'duration' as duration,
  data ->> 'category' as category,
  data ->> 'audioUrl' as "audioUrl",
  coalesce((data ->> 'isActive')::boolean, true) as "isActive",
  created_at,
  updated_at
from public.app_documents
where collection = 'audio_tracks';

create or replace view public.reels_view as
select
  id,
  data ->> 'authorId' as "authorId",
  data ->> 'caption' as caption,
  data ->> 'mediaUrl' as "videoUrl",
  data ->> 'coverUrl' as "coverUrl",
  data ->> 'audioTrack' as "audioTrack",
  data ->> 'audioUrl' as "audioUrl",
  coalesce((data ->> 'likesCount')::int, 0) as "likesCount",
  coalesce((data ->> 'commentsCount')::int, 0) as "commentsCount",
  data ->> 'status' as status,
  created_at,
  updated_at
from public.app_documents
where collection = 'reels';

create or replace view public.posts_view as
select
  id,
  data ->> 'authorId' as "authorId",
  data ->> 'caption' as caption,
  data -> 'mediaUrls' as "mediaUrls",
  coalesce((data ->> 'likesCount')::int, 0) as "likesCount",
  coalesce((data ->> 'commentsCount')::int, 0) as "commentsCount",
  created_at,
  updated_at
from public.app_documents
where collection = 'posts';

-- Real profiles table for direct user profile lookups & writes on login
drop view if exists public.profiles_view;
create table if not exists public.profiles (
  id text primary key,
  uid text not null,
  username text not null,
  "displayName" text not null default 'STARKAR Member',
  email text not null default '',
  "avatarUrl" text not null default '',
  bio text not null default '',
  website text not null default '',
  location text not null default '',
  "isPrivate" boolean not null default false,
  "followersCount" integer not null default 0,
  "followingCount" integer not null default 0,
  "postsCount" integer not null default 0,
  "reelsCount" integer not null default 0,
  status text not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Public read profiles" on public.profiles;
create policy "Public read profiles"
  on public.profiles
  for select
  using (true);

drop policy if exists "Users insert own profile" on public.profiles;
create policy "Users insert own profile"
  on public.profiles
  for insert
  with check (auth.role() = 'authenticated' and (id = auth.uid()::text or public.is_starkar_admin()));

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile"
  on public.profiles
  for update
  using (auth.role() = 'authenticated' and (id = auth.uid()::text or public.is_starkar_admin()))
  with check (auth.role() = 'authenticated');

-- Public Storage Bucket 'uploads' for Audio, Reels, and Images
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'uploads',
  'uploads',
  true,
  20971520,
  array[
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'video/mp4',
    'video/webm',
    'video/quicktime',
    'audio/mpeg',
    'audio/mp3',
    'audio/mp4',
    'audio/x-m4a',
    'audio/wav',
    'audio/webm',
    'audio/ogg',
    'audio/aac'
  ]
)
on conflict (id) do update
  set public = true;

drop policy if exists "Public read uploads" on storage.objects;
create policy "Public read uploads"
  on storage.objects
  for select
  using (bucket_id = 'uploads');

drop policy if exists "Authenticated upload to uploads" on storage.objects;
create policy "Authenticated upload to uploads"
  on storage.objects
  for insert
  to authenticated
  with check (bucket_id = 'uploads');

drop policy if exists "Authenticated update own uploads" on storage.objects;
create policy "Authenticated update own uploads"
  on storage.objects
  for update
  to authenticated
  using (bucket_id = 'uploads' and owner = auth.uid());

drop policy if exists "Authenticated delete own uploads" on storage.objects;
create policy "Authenticated delete own uploads"
  on storage.objects
  for delete
  to authenticated
  using (bucket_id = 'uploads' and owner = auth.uid());

-- Dedicated Stories Table (image/video URL, caption, audio, duration)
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
