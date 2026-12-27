-- STARKAR: Merge Duplicate Direct Conversations & Prevent Future Duplicates
-- Run this once in Supabase Dashboard -> SQL Editor.
-- Safe & idempotent: keeps ALL messages (zero data loss) and enforces 1 User Pair = 1 Chat Box.

-- 1. Order-independent canonical pair key helper: (A, B) and (B, A) produce the exact same key
create or replace function public.starkar_direct_pair_key(participant_ids jsonb)
returns text
language sql
immutable
as $$
  select case
    when jsonb_typeof(participant_ids) = 'array' and jsonb_array_length(participant_ids) = 2 then
      least(participant_ids ->> 0, participant_ids ->> 1)
      || '__' ||
      greatest(participant_ids ->> 0, participant_ids ->> 1)
    else null
  end;
$$;

-- 2. Merge any existing duplicate direct conversations (preserves every message)
do $$
declare
  grp record;
  dup_id text;
  winner_id text;
  p_a text;
  p_b text;
  latest_msg record;
begin
  for grp in
    select
      public.starkar_direct_pair_key(data -> 'participantIds') as pair_key,
      array_agg(
        id
        order by
          coalesce((data ->> 'isLocked')::boolean, false) desc,
          case when id = 'dm_' || public.starkar_direct_pair_key(data -> 'participantIds') then 0 else 1 end asc,
          created_at asc,
          id asc
      ) as conv_ids
    from public.app_documents
    where collection = 'conversations'
      and coalesce(data ->> 'type', 'direct') = 'direct'
      and jsonb_typeof(data -> 'participantIds') = 'array'
      and jsonb_array_length(data -> 'participantIds') = 2
    group by 1
  loop
    if grp.pair_key is null then
      continue;
    end if;

    winner_id := grp.conv_ids[1];
    p_a := split_part(grp.pair_key, '__', 1);
    p_b := split_part(grp.pair_key, '__', 2);

    if array_length(grp.conv_ids, 1) > 1 then
      for i in 2 .. array_length(grp.conv_ids, 1) loop
        dup_id := grp.conv_ids[i];

        -- Copy all messages to winner conversation (keep original message IDs, skip duplicates)
        insert into public.app_documents (collection, id, data, owner_id, created_at, updated_at)
        select
          'conversations/' || winner_id || '/messages',
          id,
          data,
          owner_id,
          created_at,
          updated_at
        from public.app_documents
        where collection = 'conversations/' || dup_id || '/messages'
        on conflict (collection, id) do nothing;

        -- Delete duplicate message copies & duplicate conversation row
        delete from public.app_documents
        where collection = 'conversations/' || dup_id || '/messages';

        delete from public.app_documents
        where collection = 'conversations' and id = dup_id;
      end loop;
    end if;

    -- Backfill canonical pairKey, sorted participantIds, and freshest message preview
    select data, created_at
      into latest_msg
    from public.app_documents
    where collection = 'conversations/' || winner_id || '/messages'
    order by created_at desc
    limit 1;

    update public.app_documents
    set data = jsonb_set(
      jsonb_set(
        data,
        '{pairKey}',
        to_jsonb(grp.pair_key),
        true
      ),
      '{participantIds}',
      jsonb_build_array(p_a, p_b),
      true
    ) || case
      when latest_msg.data is not null and coalesce(latest_msg.data ->> 'text', '') <> '' then
        jsonb_build_object(
          'lastMessagePreview', left(latest_msg.data ->> 'text', 120),
          'lastMessageSenderId', coalesce(latest_msg.data ->> 'senderId', data ->> 'lastMessageSenderId')
        )
      else '{}'::jsonb
    end,
    updated_at = greatest(updated_at, coalesce(latest_msg.created_at, updated_at))
    where collection = 'conversations' and id = winner_id;
  end loop;
end;
$$;

-- 3. Enforce unique rule so the same user pair can NEVER have duplicate direct chats again
create unique index if not exists uq_app_documents_direct_conversation_pair
  on public.app_documents ((public.starkar_direct_pair_key(data -> 'participantIds')))
  where collection = 'conversations'
    and coalesce(data ->> 'type', 'direct') = 'direct'
    and jsonb_typeof(data -> 'participantIds') = 'array'
    and jsonb_array_length(data -> 'participantIds') = 2;

-- 4. Allow either participant in a direct conversation to clean up merged duplicate rows via app RLS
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
      or (collection = 'conversations' and data -> 'participantIds' ? auth.uid()::text)
    )
  );
