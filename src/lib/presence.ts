import { useEffect, useState } from 'react';
import {
  collection,
  db,
  doc,
  ensureSupabase,
  onSnapshot,
  serverTimestamp,
  setDoc,
} from './db';
import type { PresenceDoc, PublicProfile } from './types';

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

// Track whether public.profiles has the optional is_online / last_seen columns yet
let profilesColumnsSupported: boolean | null = null;

async function syncProfileOnlineColumns(
  uid: string,
  isOnline: boolean,
  lastSeenIso: string,
): Promise<void> {
  if (profilesColumnsSupported === false) return;
  try {
    const sb = await ensureSupabase();
    const { error } = await sb
      .from('profiles')
      .update({
        is_online: isOnline,
        last_seen: lastSeenIso,
      })
      .eq('id', uid);
    if (error) {
      // Column doesn't exist yet (migration not run) — silently stop trying this session
      if (error.code === '42703' || error.code === 'PGRST204' || /is_online|last_seen/i.test(error.message)) {
        profilesColumnsSupported = false;
      }
    } else {
      profilesColumnsSupported = true;
    }
  } catch {
    // Non-blocking best-effort column mirror
  }
}

export interface PresenceWritePayload {
  uid: string;
  displayName?: string;
  username?: string;
  avatarUrl?: string;
  showActivityStatus?: boolean;
}

/**
 * Persists real online status + last_seen timestamp to Supabase Realtime (presence doc)
 * and mirrors `is_online` + `last_seen` to public.profiles when columns exist.
 */
export async function writePresenceStatus(
  user: PresenceWritePayload,
  isOnline: boolean,
): Promise<void> {
  if (!user.uid) return;
  const nowIso = new Date().toISOString();
  const presenceRef = doc(db, 'presence', user.uid);

  await Promise.allSettled([
    setDoc(
      presenceRef,
      {
        uid: user.uid,
        displayName: (user.displayName || 'Creator').slice(0, 60),
        username: (user.username || 'user').slice(0, 30),
        avatarUrl: user.avatarUrl || '',
        showActivityStatus: user.showActivityStatus !== false,
        isOnline,
        is_online: isOnline,
        last_seen: nowIso,
        lastActiveAt: serverTimestamp(),
      },
      { merge: true },
    ),
    syncProfileOnlineColumns(user.uid, isOnline, nowIso),
  ]);
}

/**
 * Global presence heartbeat hook (30s interval + 2m idle timeout + tab hide/close).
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

      // Refresh online status & last_seen every 30 seconds while active
      heartbeatTimer = window.setInterval(() => {
        if (document.visibilityState !== 'visible') return;
        const idleMs = Date.now() - lastActivityAt;
        if (idleMs >= ONLINE_TIMEOUT_MS) {
          sendStatus(false);
        } else {
          sendStatus(true, true);
        }
      }, HEARTBEAT_INTERVAL_MS);

      // Detect 2-minute inactivity promptly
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

// ─── Shared Realtime Presence Store (single channel for the whole app) ─────
type StoreListener = (map: Record<string, PresenceEntry>) => void;

let sharedMap: Record<string, PresenceEntry> = {};
const storeListeners = new Set<StoreListener>();
let storeUnsub: (() => void) | null = null;
let profileMirrorUnsub: (() => void) | null = null;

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

function parsePresenceDoc(raw: Partial<PresenceDoc> & Record<string, unknown>, fallbackId: string): PresenceEntry | null {
  const uid = typeof raw.uid === 'string' && raw.uid ? raw.uid : fallbackId;
  if (!uid) return null;
  const isOnlineBool =
    typeof raw.is_online === 'boolean'
      ? raw.is_online
      : typeof raw.isOnline === 'boolean'
        ? raw.isOnline
        : false;
  const lastSeenMs = Math.max(toEpochMs(raw.last_seen), toEpochMs(raw.lastActiveAt));
  return {
    uid,
    is_online: isOnlineBool,
    last_seen: lastSeenMs,
    showActivityStatus: raw.showActivityStatus !== false,
    displayName: typeof raw.displayName === 'string' ? raw.displayName : undefined,
    username: typeof raw.username === 'string' ? raw.username : undefined,
    avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : undefined,
  };
}

function ensureStoreStarted() {
  if (storeUnsub) return;

  storeUnsub = onSnapshot(
    collection(db, 'presence'),
    (snap) => {
      const next: Record<string, PresenceEntry> = { ...sharedMap };
      snap.docs.forEach((d) => {
        const parsed = parsePresenceDoc(d.data() as Record<string, unknown>, d.id);
        if (parsed) next[parsed.uid] = parsed;
      });
      sharedMap = next;
      emitSharedMap();
    },
    () => {
      // Keep last known map on transient error
    },
  );

  // Also subscribe to public.profiles realtime updates in case SQL updates is_online/last_seen directly
  void ensureSupabase()
    .then((sb) => {
      if (storeListeners.size === 0 || profileMirrorUnsub) return;
      const channel = sb
        .channel('starkar:profiles-presence')
        .on(
          'postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'profiles' },
          (payload) => {
            const row = payload.new as Record<string, unknown> | undefined;
            if (!row) return;
            const uid = typeof row.id === 'string' ? row.id : typeof row.uid === 'string' ? row.uid : '';
            if (!uid) return;
            if (typeof row.is_online !== 'boolean' && !row.last_seen) return;

            const prev = sharedMap[uid];
            const incomingMs = toEpochMs(row.last_seen);
            if (prev && prev.last_seen > incomingMs) return;

            sharedMap = {
              ...sharedMap,
              [uid]: {
                uid,
                is_online: typeof row.is_online === 'boolean' ? row.is_online : Boolean(prev?.is_online),
                last_seen: incomingMs || prev?.last_seen || 0,
                showActivityStatus: prev?.showActivityStatus ?? true,
                displayName: prev?.displayName,
                username: prev?.username,
                avatarUrl: prev?.avatarUrl,
              },
            };
            emitSharedMap();
          },
        )
        .subscribe();

      profileMirrorUnsub = () => {
        void sb.removeChannel(channel);
      };
    })
    .catch(() => {});
}

function stopStoreIfUnused() {
  if (storeListeners.size > 0) return;
  storeUnsub?.();
  storeUnsub = null;
  profileMirrorUnsub?.();
  profileMirrorUnsub = null;
}

/**
 * Checks strictly whether a user is genuinely online right now.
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
 * React hook giving live Realtime online status for every user across the app.
 */
export function usePresenceMap() {
  const [map, setMap] = useState<Record<string, PresenceEntry>>(sharedMap);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    const listener: StoreListener = (next) => setMap(next);
    storeListeners.add(listener);
    ensureStoreStarted();
    setMap(sharedMap);

    // Periodically re-check 2-minute freshness so crashed/offline users lose their dot without refresh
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

/**
 * Formats a `last_seen` epoch millisecond timestamp as a short readable label.
 */
export function formatLastSeen(lastSeenMs: number, nowMs = Date.now()): string {
  if (!lastSeenMs || lastSeenMs <= 0) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - lastSeenMs) / 1000));
  if (diffSec < 60) return 'Last seen just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `Last seen ${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `Last seen ${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return 'Last seen yesterday';
  if (diffDay < 7) return `Last seen ${diffDay}d ago`;
  return `Last seen ${new Date(lastSeenMs).toLocaleDateString()}`;
}
