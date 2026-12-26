import {
  Timestamp,
  collection,
  db,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from './db';
import { ensureSupabase } from './supabase';
import type { PollOption, Story } from './types';

export interface CreateStoryInput {
  authorId: string;
  authorUsername: string;
  authorDisplayName: string;
  authorAvatarUrl?: string;
  authorIsGoldenStar?: boolean;
  storyType: 'text' | 'photo' | 'video' | 'poll' | 'question';
  caption?: string;
  textContent?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
  audioTrack?: string;
  audioUrl?: string;
  durationSeconds?: number;
  bgTheme?: 'obsidian' | 'gold' | 'charcoal' | 'velvet';
  pollQuestion?: string;
  pollOptions?: PollOption[];
  closeFriendsOnly?: boolean;
  expiresAt?: string;
}

interface RawStoryRow {
  id: string;
  authorId?: string;
  authorUsername?: string;
  authorDisplayName?: string;
  authorAvatarUrl?: string;
  authorIsGoldenStar?: boolean;
  storyType?: Story['storyType'];
  caption?: string;
  textContent?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
  audioTrack?: string;
  audioUrl?: string;
  durationSeconds?: number;
  bgTheme?: Story['bgTheme'];
  pollQuestion?: string;
  pollOptions?: PollOption[];
  closeFriendsOnly?: boolean;
  viewersCount?: number;
  likesCount?: number;
  expiresAt?: string;
  created_at?: string;
}

const STORIES_TABLE = 'stories';

const localStoryListeners = new Set<() => void>();

function notifyLocalStoriesChanged() {
  localStoryListeners.forEach((cb) => {
    try {
      cb();
    } catch {
      // ignore subscriber errors
    }
  });
}

function generateStoryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function isMissingStoriesTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '').toUpperCase();
  const msg = String(err.message || '').toLowerCase();
  return (
    code === 'PGRST205' ||
    code === '42P01' ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache') ||
    (msg.includes('relation') && msg.includes('does not exist'))
  );
}

function parseTimestamp(iso?: string | Timestamp | null): Timestamp | null {
  if (!iso) return null;
  if (iso instanceof Timestamp) return iso;
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? Timestamp.fromMillis(ms) : null;
}

function mapTableRowToStory(row: RawStoryRow): Story {
  const cleanCaption = (row.caption || row.textContent || '').trim();
  return {
    id: row.id,
    authorId: row.authorId || '',
    authorUsername: row.authorUsername || '',
    authorDisplayName: row.authorDisplayName || 'Creator',
    authorAvatarUrl: row.authorAvatarUrl || '',
    authorIsGoldenStar: Boolean(row.authorIsGoldenStar),
    storyType: row.storyType || 'photo',
    caption: cleanCaption,
    textContent: cleanCaption,
    mediaUrl: row.mediaUrl || '',
    mediaType: row.mediaType || (row.storyType === 'video' ? 'video' : 'image'),
    audioTrack: row.audioTrack || '',
    audioUrl: row.audioUrl || '',
    durationSeconds: Number(row.durationSeconds) || 15,
    bgTheme: row.bgTheme || 'obsidian',
    pollQuestion: row.pollQuestion || '',
    pollOptions: Array.isArray(row.pollOptions) ? row.pollOptions : [],
    closeFriendsOnly: Boolean(row.closeFriendsOnly),
    viewersCount: Number(row.viewersCount) || 0,
    likesCount: Number(row.likesCount) || 0,
    expiresAt: row.expiresAt || '',
    createdAt: parseTimestamp(row.created_at),
  };
}

/**
 * Inserts a new Story into Supabase `public.stories` table with mediaUrl, caption,
 * audio, and duration. Also mirrors to `app_documents` so existing views stay in sync.
 * Throws a clear, human-readable error if Supabase rejects the insert.
 */
export async function createStoryRecord(input: CreateStoryInput): Promise<string> {
  const sb = await ensureSupabase();
  const { data: sessionData, error: sessionError } = await sb.auth.getSession();
  if (sessionError) {
    throw new Error(`Authentication check failed: ${sessionError.message}`);
  }
  const sessionUid = sessionData.session?.user?.id;
  if (!sessionUid) {
    throw new Error('Please sign in again before sharing a story.');
  }

  const id = generateStoryId();
  const nowIso = new Date().toISOString();
  const expiresAt = input.expiresAt || new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const cleanCaption = (input.caption ?? input.textContent ?? '').trim().slice(0, 280);
  const cleanDuration = Math.min(40, Math.max(5, Number(input.durationSeconds) || 15));
  const cleanMediaUrl = (input.mediaUrl || '').trim();
  const resolvedMediaType: 'image' | 'video' =
    input.mediaType || (input.storyType === 'video' ? 'video' : 'image');

  const tablePayload = {
    id,
    authorId: sessionUid,
    authorUsername: (input.authorUsername || '').trim().slice(0, 60),
    authorDisplayName: (input.authorDisplayName || 'STARKAR Member').trim().slice(0, 80),
    authorAvatarUrl: (input.authorAvatarUrl || '').trim(),
    authorIsGoldenStar: Boolean(input.authorIsGoldenStar),
    storyType: input.storyType,
    caption: cleanCaption,
    textContent: cleanCaption,
    mediaUrl: cleanMediaUrl,
    mediaType: resolvedMediaType,
    audioTrack: (input.audioTrack || '').trim().slice(0, 100),
    audioUrl: (input.audioUrl || '').trim().slice(0, 2000),
    durationSeconds: cleanDuration,
    bgTheme: input.bgTheme || 'obsidian',
    pollQuestion: (input.pollQuestion || '').trim().slice(0, 140),
    pollOptions: Array.isArray(input.pollOptions) ? input.pollOptions : [],
    closeFriendsOnly: Boolean(input.closeFriendsOnly),
    viewersCount: 0,
    likesCount: 0,
    expiresAt,
    created_at: nowIso,
  };

  const { error: insertError } = await sb.from(STORIES_TABLE).insert(tablePayload);

  if (insertError && !isMissingStoriesTableError(insertError)) {
    throw new Error(insertError.message || 'Failed to save story to Supabase stories table.');
  }

  if (insertError && isMissingStoriesTableError(insertError)) {
    console.warn(
      '[STARKAR Stories] public.stories table not found yet (run supabase/stories.sql). Saving to app_documents fallback.',
    );
    await setDoc(doc(db, 'stories', id), {
      ...tablePayload,
      authorId: input.authorId || sessionUid,
      createdAt: serverTimestamp(),
    });
    notifyLocalStoriesChanged();
    return id;
  }

  // Mirror into app_documents non-blockingly so views/likes subcollections stay consistent
  try {
    await setDoc(doc(db, 'stories', id), {
      ...tablePayload,
      authorId: input.authorId || sessionUid,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking: primary public.stories row already saved
  }

  notifyLocalStoriesChanged();
  return id;
}

/**
 * Updates a story row in `public.stories` (when present) and `app_documents`.
 */
export async function updateStoryRecord(
  storyId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await updateDoc(doc(db, 'stories', storyId), patch).catch(() => {});
  try {
    const sb = await ensureSupabase();
    const { error } = await sb.from(STORIES_TABLE).update(patch).eq('id', storyId);
    if (error && !isMissingStoriesTableError(error)) {
      console.warn('[STARKAR Stories] update warning:', error.message);
    }
  } catch {
    // ignore if table not present yet
  }
  notifyLocalStoriesChanged();
}

/**
 * Subscribes to active (non-expired) stories merged from both `public.stories`
 * and `app_documents` ('stories' collection), deduplicated by id.
 */
export function subscribeActiveStories(
  onUpdate: (stories: Story[]) => void,
  onError?: (err: Error) => void,
): () => void {
  let cancelled = false;
  let tableStories: Story[] = [];
  let docStories: Story[] = [];
  let unsubscribeTableRealtime: (() => void) | null = null;

  const emitMerged = () => {
    if (cancelled) return;
    const nowIso = new Date().toISOString();
    const map = new Map<string, Story>();

    for (const s of docStories) {
      map.set(s.id, s);
    }
    for (const s of tableStories) {
      const prev = map.get(s.id);
      map.set(s.id, prev ? { ...prev, ...s } : s);
    }

    const active = Array.from(map.values())
      .filter((s) => !s.expiresAt || s.expiresAt > nowIso)
      .sort((a, b) => {
        const ta = a.createdAt?.toMillis?.() ?? 0;
        const tb = b.createdAt?.toMillis?.() ?? 0;
        return tb - ta;
      })
      .slice(0, 40);

    onUpdate(active);
  };

  const fetchTableStories = async () => {
    if (cancelled) return;
    try {
      const sb = await ensureSupabase();
      const { data, error } = await sb
        .from(STORIES_TABLE)
        .select('*')
        .order('created_at', { ascending: false })
        .limit(40);
      if (error) {
        if (!isMissingStoriesTableError(error)) {
          console.warn('[STARKAR Stories] table read warning:', error.message);
        }
        return;
      }
      tableStories = ((data as RawStoryRow[]) || []).map(mapTableRowToStory);
      emitMerged();
    } catch {
      // ignore transient errors; doc listener still delivers
    }
  };

  const storiesQuery = query(
    collection(db, 'stories'),
    orderBy('createdAt', 'desc'),
    limit(40),
  );
  const unsubDocs = onSnapshot(
    storiesQuery,
    (snap) => {
      docStories = snap.docs.map((d) => {
        const data = d.data() as Omit<Story, 'id'>;
        return {
          id: d.id,
          ...data,
          caption: data.caption || data.textContent || '',
          textContent: data.textContent || data.caption || '',
        };
      });
      emitMerged();
    },
    (err) => {
      onError?.(err);
    },
  );

  void fetchTableStories();

  const localListener = () => {
    void fetchTableStories();
  };
  localStoryListeners.add(localListener);

  void ensureSupabase()
    .then((sb) => {
      if (cancelled) return;
      const channel = sb
        .channel(`starkar:stories_table:${Math.random().toString(36).slice(2, 8)}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: STORIES_TABLE },
          () => {
            void fetchTableStories();
          },
        )
        .subscribe();
      unsubscribeTableRealtime = () => {
        void sb.removeChannel(channel);
      };
    })
    .catch(() => {});

  return () => {
    cancelled = true;
    unsubDocs();
    localStoryListeners.delete(localListener);
    unsubscribeTableRealtime?.();
  };
}
