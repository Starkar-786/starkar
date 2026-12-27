import { ensureSupabase } from './supabase';
import { doc, updateDoc, notifyCollectionChange } from './db';
import type { PublicProfile } from './types';

export interface ProfileUpdatePayload {
  username: string;
  displayName: string;
  bio?: string;
  location?: string;
  website?: string;
  profileMusicTitle?: string;
  isPrivate?: boolean;
  avatarUrl?: string;
  coverUrl?: string;
  bioLinks?: Array<{ id: string; label: string; url: string; platform?: string }>;
}

/**
 * Synchronizes profile updates immediately across:
 * 1. app_documents collection 'profiles'
 * 2. app_documents collection 'users'
 * 3. Supabase standalone tables 'profiles' and 'users' (if created)
 * 4. User's existing posts, reels, and stories in app_documents and Supabase
 * 5. Window event 'starkar:profile-updated' so all mounted views refresh with 0ms delay
 * 6. Local collection change notifications
 */
export async function syncProfileUpdate(
  uid: string,
  payload: ProfileUpdatePayload,
): Promise<void> {
  const nowIso = new Date().toISOString();
  const normalizedUsername = payload.username.trim().toLowerCase();
  const displayName = payload.displayName.trim();
  const avatarUrl = payload.avatarUrl || '';

  // 1. Update app_documents 'profiles' collection
  await updateDoc(doc({ type: 'collection', path: 'profiles' }, uid), {
    username: normalizedUsername,
    displayName,
    bio: (payload.bio || '').trim().slice(0, 240),
    location: (payload.location || '').trim().slice(0, 80),
    website: (payload.website || '').trim().slice(0, 200),
    profileMusicTitle: (payload.profileMusicTitle || '').trim().slice(0, 80),
    isPrivate: Boolean(payload.isPrivate),
    avatarUrl,
    coverUrl: payload.coverUrl || '',
    bioLinks: payload.bioLinks || [],
    updatedAt: nowIso,
  });

  // 2. Also update app_documents 'users' collection so users queries stay fresh
  try {
    await updateDoc(doc({ type: 'collection', path: 'users' }, uid), {
      username: normalizedUsername,
      displayName,
      bio: (payload.bio || '').trim().slice(0, 240),
      location: (payload.location || '').trim().slice(0, 80),
      website: (payload.website || '').trim().slice(0, 200),
      avatarUrl,
      updatedAt: nowIso,
    });
  } catch {
    // Non-blocking if doc does not exist yet
  }

  // 3. Mirror directly into standalone Supabase tables if they exist
  try {
    const sb = await ensureSupabase();
    await sb
      .from('profiles')
      .update({
        username: normalizedUsername,
        displayName,
        bio: (payload.bio || '').trim().slice(0, 240),
        website: (payload.website || '').trim().slice(0, 200),
        location: (payload.location || '').trim().slice(0, 80),
        avatarUrl,
        coverUrl: payload.coverUrl || '',
        updated_at: nowIso,
      })
      .eq('id', uid);
  } catch {
    // Non-blocking if standalone profiles table not present
  }

  try {
    const sb = await ensureSupabase();
    await sb
      .from('users')
      .update({
        username: normalizedUsername,
        display_name: displayName,
      })
      .eq('id', uid);
  } catch {
    // Non-blocking if standalone users table not present
  }

  // 4. Update the user's active posts, reels, and stories in app_documents in background
  void (async () => {
    try {
      const sb = await ensureSupabase();
      // Update app_documents for posts, reels, stories authored by this user
      const collections = ['posts', 'reels', 'stories'];
      for (const col of collections) {
        const { data: rows } = await sb
          .from('app_documents')
          .select('id,data')
          .eq('collection', col)
          .limit(100);

        if (Array.isArray(rows)) {
          for (const row of rows) {
            const d = (row.data || {}) as Record<string, unknown>;
            if (d.authorId === uid) {
              const updatedData = {
                ...d,
                authorUsername: normalizedUsername,
                authorDisplayName: displayName,
                ...(avatarUrl ? { authorAvatarUrl: avatarUrl } : {}),
              };
              await sb
                .from('app_documents')
                .update({ data: updatedData, updated_at: nowIso })
                .eq('collection', col)
                .eq('id', row.id);
            }
          }
        }
      }

      // Also try standalone tables if they exist
      try {
        await sb
          .from('posts')
          .update({
            author_username: normalizedUsername,
            author_display_name: displayName,
            author_avatar_url: avatarUrl || undefined,
          })
          .eq('author_id', uid);
      } catch {
        // ignore
      }

      try {
        await sb
          .from('reels')
          .update({
            author_username: normalizedUsername,
            author_display_name: displayName,
            author_avatar_url: avatarUrl || undefined,
          })
          .eq('author_id', uid);
      } catch {
        // ignore
      }

      try {
        await sb
          .from('stories')
          .update({
            author_username: normalizedUsername,
            author_display_name: displayName,
            author_avatar_url: avatarUrl || undefined,
          })
          .eq('author_id', uid);
      } catch {
        // ignore
      }
    } catch {
      // background update non-blocking
    }
  })();

  // 5. Notify all local snapshot listeners
  notifyCollectionChange('profiles');
  notifyCollectionChange('users');
  notifyCollectionChange('posts');
  notifyCollectionChange('reels');
  notifyCollectionChange('stories');

  // 6. Broadcast window event for instant multi-screen UI refresh
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('starkar:profile-updated', {
        detail: {
          uid,
          username: normalizedUsername,
          displayName,
          avatarUrl,
        },
      }),
    );
  }
}
