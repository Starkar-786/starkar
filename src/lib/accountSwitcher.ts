import { ensureSupabase } from './supabase';
import type { User as SupabaseUser } from '@supabase/supabase-js';

export interface SavedAccount {
  uid: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  username: string | null;
  rawSession?: string | null;
  refreshToken?: string;
  accessToken?: string;
  lastActiveAt: number;
}

const SAVED_ACCOUNTS_KEY = 'starkar_saved_accounts_v1';
const SUPABASE_AUTH_KEY = 'starkar-supabase-auth';

export function getSavedAccounts(): SavedAccount[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveAccount(account: SavedAccount): void {
  if (typeof window === 'undefined') return;
  try {
    const list = getSavedAccounts();
    const existingIdx = list.findIndex((a) => a.uid === account.uid);
    const existing = existingIdx >= 0 ? list[existingIdx] : null;
    const updated: SavedAccount = {
      ...existing,
      ...account,
      rawSession: account.rawSession || existing?.rawSession,
      refreshToken: account.refreshToken || existing?.refreshToken,
      accessToken: account.accessToken || existing?.accessToken,
      lastActiveAt: Date.now(),
    };
    if (existingIdx >= 0) {
      list[existingIdx] = updated;
    } else {
      list.unshift(updated);
    }
    window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota errors
  }
}

export function removeSavedAccount(uid: string): SavedAccount[] {
  if (typeof window === 'undefined') return [];
  try {
    const list = getSavedAccounts();
    const next = list.filter((a) => a.uid !== uid);
    window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
    return next;
  } catch {
    return [];
  }
}

/**
 * Snapshots the currently active Supabase auth session from localStorage into the saved accounts list.
 */
export function snapshotActiveSession(currentUid?: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(SUPABASE_AUTH_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    const uid = currentUid || parsed?.user?.id;
    if (!uid) return;
    const list = getSavedAccounts();
    const idx = list.findIndex((a) => a.uid === uid);
    if (idx >= 0) {
      list[idx] = {
        ...list[idx],
        rawSession: raw,
        refreshToken: parsed.refresh_token || list[idx].refreshToken,
        accessToken: parsed.access_token || list[idx].accessToken,
        lastActiveAt: Date.now(),
      };
      window.localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(list));
    }
  } catch {
    // ignore
  }
}

/**
 * Automatically records the current authenticated user into saved accounts.
 */
export async function syncCurrentAccountToSaved(supabaseUser: SupabaseUser | null): Promise<void> {
  if (!supabaseUser) return;
  const meta = (supabaseUser.user_metadata || {}) as Record<string, unknown>;
  const displayName =
    (typeof meta.display_name === 'string' && meta.display_name) ||
    (typeof meta.full_name === 'string' && meta.full_name) ||
    (typeof meta.name === 'string' && meta.name) ||
    supabaseUser.email?.split('@')[0] ||
    'STARKAR Member';
  const avatarUrl =
    (typeof meta.avatar_url === 'string' && meta.avatar_url) ||
    (typeof meta.picture === 'string' && meta.picture) ||
    null;

  let refreshToken: string | undefined = undefined;
  let accessToken: string | undefined = undefined;
  let rawSession: string | null = null;
  let username: string | null = null;

  try {
    if (typeof window !== 'undefined') {
      rawSession = window.localStorage.getItem(SUPABASE_AUTH_KEY);
      if (rawSession) {
        try {
          const parsed = JSON.parse(rawSession);
          if (parsed?.user?.id === supabaseUser.id) {
            refreshToken = parsed.refresh_token;
            accessToken = parsed.access_token;
          }
        } catch {
          // ignore
        }
      }
    }

    const sb = await ensureSupabase();
    if (!refreshToken) {
      const { data: sessionData } = await sb.auth.getSession();
      if (sessionData?.session?.user?.id === supabaseUser.id) {
        refreshToken = sessionData.session.refresh_token;
        accessToken = sessionData.session.access_token;
      }
    }

    const { data } = await sb
      .from('app_documents')
      .select('data')
      .eq('collection', 'profiles')
      .eq('id', supabaseUser.id)
      .limit(1);
    if (data && Array.isArray(data) && data[0]?.data) {
      username = (data[0].data as { username?: string }).username || null;
    }
  } catch {
    // ignore
  }

  saveAccount({
    uid: supabaseUser.id,
    email: supabaseUser.email || null,
    displayName,
    avatarUrl,
    username: username || supabaseUser.email?.split('@')[0] || 'user',
    rawSession,
    refreshToken,
    accessToken,
    lastActiveAt: Date.now(),
  });
}
