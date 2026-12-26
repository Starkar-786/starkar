-- Run this in Supabase Dashboard -> SQL Editor to create the public 'uploads' Storage bucket
-- for Audio, Reels, and Images (Posts, Avatars, Covers, QR codes, Receipts).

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
