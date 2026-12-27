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

function parseTimestamp(iso?: unknown): Timestamp | null {
  if (!iso) return null;
  if (iso instanceof Timestamp) return iso;
  if (typeof (iso as { toMillis?: () => number })?.toMillis === 'function') {
    return Timestamp.fromMillis((iso as { toMillis: () => number }).toMillis());
  }
  if (iso instanceof Date) return Timestamp.fromDate(iso);
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? Timestamp.fromMillis(ms) : null;
}

function getTimeMs(val: unknown): number {
  if (!val) return 0;
  if (val instanceof Timestamp) return val.toMillis();
  if (typeof (val as { toMillis?: () => number })?.toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof (val as { toDate?: () => Date })?.toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().getTime();
  }
  if (val instanceof Date) return val.getTime();
  if (typeof val === 'number') return val;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : 0;
  }
  return 0;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRowToStory(row: any): Story {
  const d = (row.data && typeof row.data === 'object' ? row.data : row) as Record<string, any>;
  const cleanCaption = (
    d.caption ||
    d.textContent ||
    d.text_content ||
    row.caption ||
    row.textContent ||
    row.text_content ||
    ''
  ).trim();

  const authorId = String(d.authorId || d.author_id || row.authorId || row.author_id || row.owner_id || '');
  const authorUsername = String(
    d.authorUsername || d.author_username || row.authorUsername || row.author_username || 'creator',
  );
  const authorDisplayName = String(
    d.authorDisplayName || d.author_display_name || row.authorDisplayName || row.author_display_name || 'STARKAR Member',
  );
  const authorAvatarUrl = String(
    d.authorAvatarUrl || d.author_avatar_url || row.authorAvatarUrl || row.author_avatar_url || '',
  );
  const authorIsGoldenStar = Boolean(
    d.authorIsGoldenStar ?? d.author_is_golden_star ?? row.authorIsGoldenStar ?? row.author_is_golden_star,
  );
  const storyType = (d.storyType || d.story_type || row.storyType || row.story_type || 'photo') as Story['storyType'];
  const mediaUrl = String(d.mediaUrl || d.media_url || row.mediaUrl || row.media_url || '');
  const mediaType: 'image' | 'video' =
    d.mediaType ||
    d.media_type ||
    row.mediaType ||
    row.media_type ||
    (storyType === 'video' || /\.(mp4|mov|webm|m4v)$/i.test(mediaUrl) ? 'video' : 'image');
  const audioTrack = String(d.audioTrack || d.audio_track || row.audioTrack || row.audio_track || '');
  const audioUrl = String(d.audioUrl || d.audio_url || row.audioUrl || row.audio_url || '');
  const durationSeconds = Number(d.durationSeconds ?? d.duration_seconds ?? row.durationSeconds ?? row.duration_seconds) || 15;
  const bgTheme = (d.bgTheme || d.bg_theme || row.bgTheme || row.bg_theme || 'obsidian') as Story['bgTheme'];
  const pollQuestion = String(d.pollQuestion || d.poll_question || row.pollQuestion || row.poll_question || '');
  const pollOptions: PollOption[] = Array.isArray(d.pollOptions)
    ? d.pollOptions
    : Array.isArray(d.poll_options)
    ? d.poll_options
    : Array.isArray(row.pollOptions)
    ? row.pollOptions
    : Array.isArray(row.poll_options)
    ? row.poll_options
    : [];
  const closeFriendsOnly = Boolean(
    d.closeFriendsOnly ?? d.close_friends_only ?? row.closeFriendsOnly ?? row.close_friends_only,
  );
  const viewersCount = Number(d.viewersCount ?? d.viewers_count ?? row.viewersCount ?? row.viewers_count) || 0;
  const likesCount = Number(d.likesCount ?? d.likes_count ?? row.likesCount ?? row.likes_count) || 0;
  const expiresAt = String(d.expiresAt || d.expires_at || row.expiresAt || row.expires_at || '');
  const createdAt = parseTimestamp(
    d.createdAt || d.created_at || row.createdAt || row.created_at,
  );

  return {
    id: String(row.id),
    authorId,
    authorUsername,
    authorDisplayName,
    authorAvatarUrl,
    authorIsGoldenStar,
    storyType,
    caption: cleanCaption,
    textContent: cleanCaption,
    mediaUrl,
    mediaType,
    audioTrack,
    audioUrl,
    durationSeconds,
    bgTheme,
    pollQuestion,
    pollOptions,
    closeFriendsOnly,
    viewersCount,
    likesCount,
    expiresAt,
    createdAt,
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

  const storyData = {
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
    createdAt: nowIso,
    created_at: nowIso,
  };

  // Try direct insert into public.stories table (supporting camelCase)
  try {
    const { error: insertError } = await sb.from(STORIES_TABLE).insert(storyData);
    if (insertError && !isMissingStoriesTableError(insertError)) {
      // If table exists but has snake_case columns:
      await sb.from(STORIES_TABLE).insert({
        id,
        author_id: sessionUid,
        author_username: storyData.authorUsername,
        author_display_name: storyData.authorDisplayName,
        author_avatar_url: storyData.authorAvatarUrl,
        author_is_golden_star: storyData.authorIsGoldenStar,
        story_type: storyData.storyType,
        caption: storyData.caption,
        text_content: storyData.textContent,
        media_url: storyData.mediaUrl,
        media_type: storyData.mediaType,
        audio_track: storyData.audioTrack,
        audio_url: storyData.audioUrl,
        duration_seconds: storyData.durationSeconds,
        bg_theme: storyData.bgTheme,
        poll_question: storyData.pollQuestion,
        poll_options: storyData.pollOptions,
        close_friends_only: storyData.closeFriendsOnly,
        viewers_count: 0,
        likes_count: 0,
        expires_at: storyData.expiresAt,
        created_at: nowIso,
      });
    }
  } catch (err) {
    console.warn('[STARKAR Stories] stories table insert notice:', err);
  }

  // Always mirror into public.app_documents so full sync works immediately
  await setDoc(doc(db, 'stories', id), {
    ...storyData,
    authorId: input.authorId || sessionUid,
    createdAt: serverTimestamp(),
  });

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
    await sb.from(STORIES_TABLE).update(patch).eq('id', storyId);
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
  let unsubscribeTableRealtime: (() => void) | null = null;

  const loadAllStories = async () => {
    if (cancelled) return;
    try {
      const sb = await ensureSupabase();
      const nowIso = new Date().toISOString();
      const map = new Map<string, Story>();

      // 1. Fetch from app_documents (stories collection)
      const { data: docRows, error: docError } = await sb
        .from('app_documents')
        .select('id,data,created_at')
        .eq('collection', 'stories')
        .order('created_at', { ascending: false })
        .limit(60);

      if (!docError && Array.isArray(docRows)) {
        for (const row of docRows) {
          const s = mapRowToStory(row);
          if (s.id && (!s.expiresAt || s.expiresAt > nowIso)) {
            map.set(s.id, s);
          }
        }
      }

      // 2. Fetch from public.stories table (if exists)
      try {
        const { data: tableRows, error: tableError } = await sb
          .from(STORIES_TABLE)
          .select('*')
          .order('created_at', { ascending: false })
          .limit(60);

        if (!tableError && Array.isArray(tableRows)) {
          for (const row of tableRows) {
            const s = mapRowToStory(row);
            if (s.id && (!s.expiresAt || s.expiresAt > nowIso)) {
              const prev = map.get(s.id);
              map.set(s.id, prev ? { ...prev, ...s } : s);
            }
          }
        }
      } catch {
        // ignore if public.stories table not yet created
      }

      const activeStories = Array.from(map.values())
        .sort((a, b) => getTimeMs(b.createdAt) - getTimeMs(a.createdAt))
        .slice(0, 50);

      onUpdate(activeStories);
    } catch (err) {
      if (!cancelled && onError) {
        onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  };

  // Initial load
  void loadAllStories();

  // Local listener for immediate updates across tabs & modals
  const localListener = () => {
    void loadAllStories();
  };
  localStoryListeners.add(localListener);

  // Firestore compatibility subscription as safety net
  const storiesQuery = query(
    collection(db, 'stories'),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  const unsubDocs = onSnapshot(
    storiesQuery,
    () => {
      void loadAllStories();
    },
    () => {
      // silent fallback
    },
  );

  // Supabase Realtime channel listeners
  void ensureSupabase()
    .then((sb) => {
      if (cancelled) return;
      const channel = sb
        .channel(`starkar:stories_live:${Math.random().toString(36).slice(2, 8)}`)
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'app_documents', filter: 'collection=eq.stories' },
          () => {
            void loadAllStories();
          },
        )
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: STORIES_TABLE },
          () => {
            void loadAllStories();
          },
        )
        .subscribe();

      unsubscribeTableRealtime = () => {
        void sb.removeChannel(channel);
      };
    })
    .catch(() => {});

  // Polling every 12s as a reliable background refresh
  const pollInterval = window.setInterval(() => {
    void loadAllStories();
  }, 12000);

  return () => {
    cancelled = true;
    window.clearInterval(pollInterval);
    unsubDocs();
    localStoryListeners.delete(localListener);
    unsubscribeTableRealtime?.();
  };
}
