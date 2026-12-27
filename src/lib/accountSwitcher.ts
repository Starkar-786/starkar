import { ensureSupabase } from './supabase';
import type { User as SupabaseUser } from '@supabase/supabase-js';

export interface SavedAccount {
  uid: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  username: string | null;
  refreshToken?: string;
  accessToken?: string;
  lastActiveAt: number;
}

const SAVED_ACCOUNTS_KEY = 'starkar_saved_accounts_v1';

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
  let username: string | null = null;

  try {
    const sb = await ensureSupabase();
    const { data: sessionData } = await sb.auth.getSession();
    if (sessionData?.session?.user?.id === supabaseUser.id) {
      refreshToken = sessionData.session.refresh_token;
      accessToken = sessionData.session.access_token;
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
    refreshToken,
    accessToken,
    lastActiveAt: Date.now(),
  });
}
