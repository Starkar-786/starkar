import { useEffect, useState } from 'react';
import { ensureSupabase } from './db';
import type { PublicProfile } from './types';

/** Heartbeat refresh interval: 30 seconds */
export const HEARTBEAT_INTERVAL_MS = 30 * 1000;
/** Consider a user offline after 2 minutes of inactivity or stale heartbeat */
export const ONLINE_TIMEOUT_MS = 2 * 60 * 1000;

export interface PresenceEntry {
  uid: string;
  is_online: boolean;
  last_seen: number; // epoch ms
  showActivityStatus?: boolean;
  displayName?: string;
  username?: string;
  avatarUrl?: string;
}

function toEpochMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof value === 'object' && value !== null) {
    const maybe = value as { toMillis?: () => number; seconds?: number };
    if (typeof maybe.toMillis === 'function') {
      try {
        return maybe.toMillis();
      } catch {
        return 0;
      }
    }
    if (typeof maybe.seconds === 'number') return maybe.seconds * 1000;
  }
  return 0;
}

export interface PresenceWritePayload {
  uid: string;
  displayName?: string;
  username?: string;
  avatarUrl?: string;
  showActivityStatus?: boolean;
}

/**
 * Updates `is_online` and `last_seen` directly in Supabase `public.profiles` table
 * (authoritative source) and updates local shared cache immediately.
 */
export async function writePresenceStatus(
  user: PresenceWritePayload,
  isOnline: boolean,
): Promise<void> {
  if (!user.uid) return;
  const nowIso = new Date().toISOString();
  const nowMs = Date.parse(nowIso);

  // Optimistic local update so UI reflects status immediately
  const prev = sharedMap[user.uid];
  sharedMap = {
    ...sharedMap,
    [user.uid]: {
      uid: user.uid,
      is_online: isOnline,
      last_seen: nowMs,
      showActivityStatus: user.showActivityStatus !== false,
      displayName: user.displayName || prev?.displayName,
      username: user.username || prev?.username,
      avatarUrl: user.avatarUrl || prev?.avatarUrl,
    },
  };
  emitSharedMap();

  try {
    const sb = await ensureSupabase();
    await sb
      .from('profiles')
      .update({
        is_online: isOnline,
        last_seen: nowIso,
      })
      .eq('id', user.uid);
  } catch {
    // Non-blocking best-effort update to public.profiles
  }
}

/**
 * Global presence heartbeat hook backed by Supabase `public.profiles`
 * (30s interval + 2m idle timeout + instant offline on tab hide/close).
 */
export function usePresenceHeartbeat(
  profile:
    | Pick<PublicProfile, 'uid' | 'displayName' | 'username' | 'avatarUrl' | 'showActivityStatus'>
    | null
    | undefined,
): void {
  useEffect(() => {
    if (!profile?.uid) return;

    const payload: PresenceWritePayload = {
      uid: profile.uid,
      displayName: profile.displayName,
      username: profile.username,
      avatarUrl: profile.avatarUrl,
      showActivityStatus: profile.showActivityStatus,
    };

    let lastActivityAt = Date.now();
    let currentlyOnline = false;
    let heartbeatTimer: number | null = null;
    let idleCheckTimer: number | null = null;

    const sendStatus = (online: boolean, force = false) => {
      if (!force && currentlyOnline === online && !online) return;
      currentlyOnline = online;
      void writePresenceStatus(payload, online);
    };

    const stopTimers = () => {
      if (heartbeatTimer !== null) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (idleCheckTimer !== null) {
        window.clearInterval(idleCheckTimer);
        idleCheckTimer = null;
      }
    };

    const startTimers = () => {
      stopTimers();
      if (document.visibilityState !== 'visible') return;

      lastActivityAt = Date.now();
      sendStatus(true, true);

      // Refresh public.profiles.is_online + last_seen every 30 seconds while active
      heartbeatTimer = window.setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (Date.now() - lastActivityAt >= ONLINE_TIMEOUT_MS) {
          sendStatus(false);
        } else {
          sendStatus(true, true);
        }
      }, HEARTBEAT_INTERVAL_MS);

      // Check 2-minute inactivity threshold promptly
      idleCheckTimer = window.setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        if (currentlyOnline && Date.now() - lastActivityAt >= ONLINE_TIMEOUT_MS) {
          sendStatus(false);
        }
      }, 10_000);
    };

    const handleUserActivity = () => {
      lastActivityAt = Date.now();
      if (document.visibilityState === 'visible' && !currentlyOnline) {
        sendStatus(true, true);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        startTimers();
      } else {
        stopTimers();
        sendStatus(false, true);
      }
    };

    const handlePageHide = () => {
      stopTimers();
      sendStatus(false, true);
    };

    startTimers();

    const activityEvents: Array<keyof WindowEventMap> = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
      'click',
    ];
    activityEvents.forEach((evt) => {
      window.addEventListener(evt, handleUserActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);

    return () => {
      stopTimers();
      activityEvents.forEach((evt) => {
        window.removeEventListener(evt, handleUserActivity);
      });
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      sendStatus(false, true);
    };
  }, [
    profile?.uid,
    profile?.displayName,
    profile?.username,
    profile?.avatarUrl,
    profile?.showActivityStatus,
  ]);
}

// ─── Shared Realtime Store Reading Directly from public.profiles ───────────
type StoreListener = (map: Record<string, PresenceEntry>) => void;

let sharedMap: Record<string, PresenceEntry> = {};
const storeListeners = new Set<StoreListener>();
let storeStarted = false;
let profilesChannelUnsub: (() => void) | null = null;
let fallbackPollTimer: number | null = null;

function emitSharedMap() {
  const snapshot = sharedMap;
  storeListeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // ignore subscriber error
    }
  });
}

function mergeProfileRow(row: Record<string, unknown>, prev?: PresenceEntry): PresenceEntry | null {
  const uid =
    typeof row.uid === 'string' && row.uid
      ? row.uid
      : typeof row.id === 'string' && row.id
        ? row.id
        : '';
  if (!uid) return null;

  const isOnline = row.is_online === true;
  const lastSeenMs = toEpochMs(row.last_seen);
  if (prev && prev.last_seen > lastSeenMs && lastSeenMs > 0) {
    return prev;
  }

  return {
    uid,
    is_online: isOnline,
    last_seen: lastSeenMs,
    showActivityStatus: prev?.showActivityStatus ?? true,
    displayName: typeof row.displayName === 'string' ? row.displayName : prev?.displayName,
    username: typeof row.username === 'string' ? row.username : prev?.username,
    avatarUrl: typeof row.avatarUrl === 'string' ? row.avatarUrl : prev?.avatarUrl,
  };
}

export async function fetchProfilesPresenceOnce(): Promise<Record<string, PresenceEntry>> {
  const sb = await ensureSupabase();
  const { data, error } = await sb
    .from('profiles')
    .select('id, uid, username, "displayName", "avatarUrl", is_online, last_seen');
  if (error || !Array.isArray(data)) return sharedMap;

  const next: Record<string, PresenceEntry> = { ...sharedMap };
  for (const row of data as Array<Record<string, unknown>>) {
    const uid =
      typeof row.uid === 'string' && row.uid
        ? row.uid
        : typeof row.id === 'string' && row.id
          ? row.id
          : '';
    if (!uid) continue;
    const merged = mergeProfileRow(row, next[uid]);
    if (merged) next[uid] = merged;
  }
  sharedMap = next;
  emitSharedMap();
  return next;
}

function ensureStoreStarted() {
  if (storeStarted) return;
  storeStarted = true;

  // 1. Initial load straight from public.profiles
  void fetchProfilesPresenceOnce().catch(() => {});

  // 2. Realtime subscription on public.profiles table
  void ensureSupabase()
    .then((sb) => {
      if (!storeStarted || profilesChannelUnsub) return;
      const channel = sb
        .channel('starkar:profiles-online-status')
        .on(
          'postgres_changes',
          { event: '*', schema: 'public', table: 'profiles' },
          (payload) => {
            if (payload.eventType === 'DELETE') {
              const oldRow = payload.old as Record<string, unknown> | undefined;
              const delId = typeof oldRow?.id === 'string' ? oldRow.id : '';
              if (delId && delId in sharedMap) {
                const next = { ...sharedMap };
                delete next[delId];
                sharedMap = next;
                emitSharedMap();
              }
              return;
            }
            const row = payload.new as Record<string, unknown> | undefined;
            if (!row) return;
            const uid =
              typeof row.uid === 'string' && row.uid
                ? row.uid
                : typeof row.id === 'string' && row.id
                  ? row.id
                  : '';
            if (!uid) return;
            const merged = mergeProfileRow(row, sharedMap[uid]);
            if (merged) {
              sharedMap = { ...sharedMap, [uid]: merged };
              emitSharedMap();
            }
          },
        )
        .subscribe();

      profilesChannelUnsub = () => {
        void sb.removeChannel(channel);
      };
    })
    .catch(() => {});

  // 3. Gentle 30s backup sync in case Realtime socket drops briefly on mobile networks
  fallbackPollTimer = window.setInterval(() => {
    void fetchProfilesPresenceOnce().catch(() => {});
  }, HEARTBEAT_INTERVAL_MS);
}

function stopStoreIfUnused() {
  if (storeListeners.size > 0) return;
  storeStarted = false;
  profilesChannelUnsub?.();
  profilesChannelUnsub = null;
  if (fallbackPollTimer !== null) {
    window.clearInterval(fallbackPollTimer);
    fallbackPollTimer = null;
  }
}

/**
 * Strict online check backed by `public.profiles`:
 * Returns true ONLY when `is_online === true` AND `last_seen` is within 2 minutes.
 */
export function isPresenceEntryOnline(
  entry: PresenceEntry | null | undefined,
  nowMs: number,
  showActivityStatus?: boolean,
): boolean {
  if (showActivityStatus === false) return false;
  if (!entry) return false;
  if (entry.showActivityStatus === false) return false;
  if (entry.is_online !== true) return false;
  if (!entry.last_seen) return false;
  return nowMs - entry.last_seen <= ONLINE_TIMEOUT_MS;
}

/**
 * React hook giving live Realtime online status from Supabase `public.profiles`.
 */
export function usePresenceMap() {
  const [map, setMap] = useState<Record<string, PresenceEntry>>(sharedMap);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const listener: StoreListener = (next) => setMap(next);
    storeListeners.add(listener);
    ensureStoreStarted();
    setMap(sharedMap);

    // Periodically re-check 2-minute freshness so offline/crashed tabs lose their dot automatically
    const clockTimer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 15_000);

    return () => {
      window.clearInterval(clockTimer);
      storeListeners.delete(listener);
      stopStoreIfUnused();
    };
  }, []);

  const isOnline = (uid?: string | null, showActivityStatus?: boolean): boolean => {
    if (!uid) return false;
    return isPresenceEntryOnline(map[uid], nowMs, showActivityStatus);
  };

  const getLastSeen = (uid?: string | null): number => {
    if (!uid) return 0;
    return map[uid]?.last_seen || 0;
  };

  return { presenceMap: map, nowMs, isOnline, getLastSeen };
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats a `last_seen` epoch millisecond timestamp as a short readable label.
 */
export function formatLastSeen(lastSeenMs: number, nowMs = Date.now()): string {
  if (!lastSeenMs || lastSeenMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
  if (diffSec < 60) return 'Last seen just now';

  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Last seen ${diffMin} min ago`;

  const seenDate = new Date(lastSeenMs);
  const nowDate = new Date(nowMs);
  const startOfToday = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime();
  const startOfSeenDay = new Date(seenDate.getFullYear(), seenDate.getMonth(), seenDate.getDate()).getTime();
  const dayDiff = Math.round((startOfToday - startOfSeenDay) / (24 * 60 * 60 * 1000));

  if (dayDiff === 0) {
    const diffHr = Math.max(1, Math.floor(diffMin / 60));
    return `Last seen ${diffHr}h ago`;
  }
  if (dayDiff === 1) return 'Last seen Yesterday';

  return `Last seen ${seenDate.getDate()} ${SHORT_MONTHS[seenDate.getMonth()]}`;
}
