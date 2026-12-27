import {
  collection,
  db,
  deleteDoc,
  doc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  query,
} from './db';
import type { Conversation } from './types';

/**
 * Generates a deterministic, order-independent key for a 1:1 user pair.
 * (Ali, Sivani) and (Sivani, Ali) always return the exact same string.
 */
export function getDirectPairKey(uidA: string, uidB: string): string {
  const pair = [uidA.trim(), uidB.trim()].sort();
  return `${pair[0]}__${pair[1]}`;
}

/**
 * Returns the canonical sorted participant pair array.
 */
export function getSortedParticipants(uidA: string, uidB: string): [string, string] {
  const pair = [uidA.trim(), uidB.trim()].sort();
  return [pair[0], pair[1]];
}

/**
 * Deterministic primary-key ID for new direct conversations in Supabase app_documents.
 * Guarantees two simultaneous inserts converge on the exact same row.
 */
export function getDirectConversationId(uidA: string, uidB: string): string {
  return `dm_${getDirectPairKey(uidA, uidB)}`;
}

export function isDirectConversation(
  data: { type?: string; participantIds?: unknown } | null | undefined,
): boolean {
  if (!data) return false;
  const type = data.type || 'direct';
  if (type !== 'direct') return false;
  return Array.isArray(data.participantIds) && data.participantIds.length === 2;
}

export function getConversationPairKey(
  conv: { type?: string; participantIds?: string[]; pairKey?: string },
): string | null {
  if (conv.type && conv.type !== 'direct') return null;
  if (typeof conv.pairKey === 'string' && conv.pairKey.trim()) {
    return conv.pairKey.trim();
  }
  if (Array.isArray(conv.participantIds) && conv.participantIds.length === 2) {
    const [a, b] = conv.participantIds;
    if (typeof a === 'string' && typeof b === 'string' && a.trim() && b.trim()) {
      return getDirectPairKey(a, b);
    }
  }
  return null;
}

function toMillis(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : 0;
  }
  if (typeof val === 'object' && val !== null) {
    const maybe = val as { toMillis?: () => number; seconds?: number };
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

interface RawConvDoc {
  id: string;
  data: Record<string, unknown>;
}

/**
 * Chooses the canonical surviving conversation ID when duplicates exist.
 * Priority:
 *   1. Locked conversation (preserves encryption salt tied to conversation ID)
 *   2. Deterministic `dm_...` ID
 *   3. Oldest createdAt (stable original chat)
 *   4. Lexicographically smallest ID
 */
function pickWinningConversation(docs: RawConvDoc[], canonicalId: string): RawConvDoc {
  const sorted = [...docs].sort((a, b) => {
    const aLocked = Boolean(a.data.isLocked) ? 1 : 0;
    const bLocked = Boolean(b.data.isLocked) ? 1 : 0;
    if (aLocked !== bLocked) return bLocked - aLocked;

    const aCanon = a.id === canonicalId ? 1 : 0;
    const bCanon = b.id === canonicalId ? 1 : 0;
    if (aCanon !== bCanon) return bCanon - aCanon;

    const aCreated = toMillis(a.data.createdAt);
    const bCreated = toMillis(b.data.createdAt);
    if (aCreated && bCreated && aCreated !== bCreated) return aCreated - bCreated;

    return a.id.localeCompare(b.id);
  });
  return sorted[0];
}

/**
 * Deduplicates a list of conversations in memory so UI always shows 1 User = 1 Chat Box.
 */
export function deduplicateDirectConversations(
  list: Conversation[],
  myUid: string,
): Conversation[] {
  const directGroups = new Map<string, Conversation[]>();
  const nonDirect: Conversation[] = [];

  for (const conv of list) {
    if (!Array.isArray(conv.participantIds) || !conv.participantIds.includes(myUid)) {
      continue;
    }
    const pairKey = getConversationPairKey(conv);
    if (conv.type === 'direct' && pairKey) {
      const group = directGroups.get(pairKey) || [];
      group.push(conv);
      directGroups.set(pairKey, group);
    } else {
      nonDirect.push(conv);
    }
  }

  const dedupedDirect: Conversation[] = [];
  for (const [, group] of directGroups.entries()) {
    if (group.length === 1) {
      dedupedDirect.push(group[0]);
      continue;
    }
    // Keep winning conversation ID, while displaying the freshest preview/timestamp
    const participants = group[0].participantIds;
    const canonicalId = getDirectConversationId(participants[0], participants[1]);
    const winner = pickWinningConversation(
      group.map((c) => ({ id: c.id, data: c as unknown as Record<string, unknown> })),
      canonicalId,
    );
    const winnerConv = group.find((c) => c.id === winner.id) || group[0];

    const freshest = [...group].sort(
      (a, b) => toMillis(b.updatedAt) - toMillis(a.updatedAt),
    )[0];

    dedupedDirect.push({
      ...winnerConv,
      lastMessagePreview: freshest.lastMessagePreview || winnerConv.lastMessagePreview,
      lastMessageSenderId: freshest.lastMessageSenderId || winnerConv.lastMessageSenderId,
      updatedAt: freshest.updatedAt || winnerConv.updatedAt,
      isHidden: group.some((c) => Boolean(c.isHidden)),
    });
  }

  return [...dedupedDirect, ...nonDirect].sort(
    (a, b) => toMillis(b.updatedAt) - toMillis(a.updatedAt),
  );
}

/**
 * Fetches all direct conversations matching the user pair (no limit truncation).
 */
export async function findExistingDirectConversations(
  uidA: string,
  uidB: string,
): Promise<RawConvDoc[]> {
  const targetPairKey = getDirectPairKey(uidA, uidB);
  const canonicalId = getDirectConversationId(uidA, uidB);

  const snap = await getDocs(
    query(collection(db, 'conversations'), where('participantIds', 'array-contains', uidA)),
  );

  const matches: RawConvDoc[] = [];
  for (const d of snap.docs) {
    const data = d.data() as Record<string, unknown>;
    if (d.id === canonicalId) {
      matches.push({ id: d.id, data });
      continue;
    }
    if (!isDirectConversation(data)) continue;
    const pIds = data.participantIds as string[];
    const key = getConversationPairKey({
      type: 'direct',
      participantIds: pIds,
      pairKey: typeof data.pairKey === 'string' ? data.pairKey : undefined,
    });
    if (key === targetPairKey || (pIds.includes(uidA) && pIds.includes(uidB))) {
      matches.push({ id: d.id, data });
    }
  }
  return matches;
}

const activeMerges = new Set<string>();

/**
 * Merges multiple duplicate direct conversations for a pair into a single winner conversation.
 * Copies all messages preserving original message IDs (zero data loss, idempotent),
 * updates the winner's latest preview/timestamp, and deletes duplicate conversations.
 */
export async function mergeDuplicateConversationsForGroup(
  pairKey: string,
  docs: RawConvDoc[],
): Promise<{ winnerId: string; movedMessages: number; deletedDuplicates: number; mergedIds: string[] }> {
  const firstParticipants = Array.isArray(docs[0]?.data?.participantIds)
    ? (docs[0].data.participantIds as string[])
    : [];
  const canonicalId =
    firstParticipants.length === 2
      ? getDirectConversationId(firstParticipants[0], firstParticipants[1])
      : docs[0].id;

  const winner = pickWinningConversation(docs, canonicalId);
  const duplicates = docs.filter((d) => d.id !== winner.id);
  if (duplicates.length === 0) {
    return { winnerId: winner.id, movedMessages: 0, deletedDuplicates: 0, mergedIds: [] };
  }

  if (activeMerges.has(pairKey)) {
    return { winnerId: winner.id, movedMessages: 0, deletedDuplicates: 0, mergedIds: [] };
  }
  activeMerges.add(pairKey);

  let movedMessages = 0;
  let deletedDuplicates = 0;
  const mergedIds: string[] = [];

  try {
    // Track newest message across winner + all duplicates for accurate preview
    const winnerMsgsSnap = await getDocs(collection(db, 'conversations', winner.id, 'messages'));
    let newestTs = toMillis(winner.data.updatedAt);
    let newestPreview =
      typeof winner.data.lastMessagePreview === 'string' ? winner.data.lastMessagePreview : '';
    let newestSenderId =
      typeof winner.data.lastMessageSenderId === 'string' ? winner.data.lastMessageSenderId : '';

    for (const mDoc of winnerMsgsSnap.docs) {
      const mData = mDoc.data() as Record<string, unknown>;
      const mTs = toMillis(mData.createdAt);
      if (mTs >= newestTs) {
        newestTs = mTs;
        if (typeof mData.text === 'string' && mData.text.trim()) {
          newestPreview = mData.text.trim().slice(0, 120);
        }
        if (typeof mData.senderId === 'string' && mData.senderId) {
          newestSenderId = mData.senderId;
        }
      }
    }

    for (const dup of duplicates) {
      const dupMsgsSnap = await getDocs(collection(db, 'conversations', dup.id, 'messages'));
      let allCopied = true;

      for (const mDoc of dupMsgsSnap.docs) {
        const mData = mDoc.data() as Record<string, unknown>;
        try {
          await setDoc(doc(db, 'conversations', winner.id, 'messages', mDoc.id), mData, {
            merge: true,
          });
          movedMessages += 1;

          const mTs = toMillis(mData.createdAt);
          if (mTs >= newestTs) {
            newestTs = mTs;
            if (typeof mData.text === 'string' && mData.text.trim()) {
              newestPreview = mData.text.trim().slice(0, 120);
            }
            if (typeof mData.senderId === 'string' && mData.senderId) {
              newestSenderId = mData.senderId;
            }
          }
        } catch (copyErr) {
          allCopied = false;
          console.error('[STARKAR ChatMerge] Failed copying message:', mDoc.id, copyErr);
        }
      }

      // Also check dup conversation's own preview if it had no messages yet
      const dupUpdated = toMillis(dup.data.updatedAt);
      if (dupUpdated > newestTs && typeof dup.data.lastMessagePreview === 'string') {
        newestTs = dupUpdated;
        newestPreview = dup.data.lastMessagePreview.slice(0, 120);
        if (typeof dup.data.lastMessageSenderId === 'string') {
          newestSenderId = dup.data.lastMessageSenderId;
        }
      }

      // Only delete duplicate conversation & its old message copies after EVERY message copied safely
      if (allCopied) {
        for (const mDoc of dupMsgsSnap.docs) {
          try {
            await deleteDoc(doc(db, 'conversations', dup.id, 'messages', mDoc.id));
          } catch {
            // Non-fatal if RLS prevents cleanup of another user's message copy
          }
        }
        try {
          await deleteDoc(doc(db, 'conversations', dup.id));
          deletedDuplicates += 1;
          mergedIds.push(dup.id);
        } catch (delErr) {
          console.warn('[STARKAR ChatMerge] Duplicate chat could not be deleted (RLS):', dup.id, delErr);
        }
      }
    }

    // Ensure winner carries canonical pairKey, sorted participantIds, and freshest preview
    const sortedParticipants =
      firstParticipants.length === 2
        ? getSortedParticipants(firstParticipants[0], firstParticipants[1])
        : firstParticipants;

    await updateDoc(doc(db, 'conversations', winner.id), {
      pairKey,
      participantIds: sortedParticipants,
      ...(newestPreview ? { lastMessagePreview: newestPreview } : {}),
      ...(newestSenderId ? { lastMessageSenderId: newestSenderId } : {}),
      ...(docs.some((d) => Boolean(d.data.isHidden)) ? { isHidden: true } : {}),
      updatedAt: newestTs > 0 ? new Date(newestTs).toISOString() : serverTimestamp(),
    }).catch(() => {});

    return { winnerId: winner.id, movedMessages, deletedDuplicates, mergedIds };
  } finally {
    activeMerges.delete(pairKey);
  }
}

/**
 * Automatically finds and merges ALL duplicate direct chats for the signed-in user.
 */
export async function autoMergeAllMyDuplicates(
  myUid: string,
): Promise<{
  mergedGroups: number;
  movedMessages: number;
  deletedDuplicates: number;
  idRemap: Record<string, string>;
}> {
  const snap = await getDocs(
    query(collection(db, 'conversations'), where('participantIds', 'array-contains', myUid)),
  );

  const groups = new Map<string, RawConvDoc[]>();
  for (const d of snap.docs) {
    const data = d.data() as Record<string, unknown>;
    if (!isDirectConversation(data)) continue;
    const pIds = data.participantIds as string[];
    const key = getDirectPairKey(pIds[0], pIds[1]);
    const list = groups.get(key) || [];
    list.push({ id: d.id, data });
    groups.set(key, list);
  }

  let mergedGroups = 0;
  let movedMessages = 0;
  let deletedDuplicates = 0;
  const idRemap: Record<string, string> = {};

  for (const [pairKey, docs] of groups.entries()) {
    if (docs.length < 2) {
      // Backfill canonical pairKey if missing on single existing direct chat
      const only = docs[0];
      if (only && only.data.pairKey !== pairKey) {
        await updateDoc(doc(db, 'conversations', only.id), { pairKey }).catch(() => {});
      }
      continue;
    }
    const res = await mergeDuplicateConversationsForGroup(pairKey, docs);
    mergedGroups += 1;
    movedMessages += res.movedMessages;
    deletedDuplicates += res.deletedDuplicates;
    for (const dupId of res.mergedIds) {
      idRemap[dupId] = res.winnerId;
    }
  }

  return { mergedGroups, movedMessages, deletedDuplicates, idRemap };
}

export interface EnsureDirectConversationOptions {
  myUid: string;
  otherUid: string;
  otherDisplayName?: string;
  initialPreview?: string;
  isLocked?: boolean;
  disappearingHours?: number;
}

/**
 * Finds, merges (if duplicates exist), or atomically creates the single direct conversation
 * for the pair (myUid, otherUid). Guaranteed: 1 User Pair = 1 Chat Box.
 */
export async function ensureDirectConversation({
  myUid,
  otherUid,
  otherDisplayName = 'Direct Chat',
  initialPreview = 'Conversation started',
  isLocked = false,
  disappearingHours = 0,
}: EnsureDirectConversationOptions): Promise<string> {
  const pairKey = getDirectPairKey(myUid, otherUid);
  const canonicalId = getDirectConversationId(myUid, otherUid);
  const sortedParticipants = getSortedParticipants(myUid, otherUid);

  // 1. Always check Supabase first (never rely on stale React state or limit(40))
  const existing = await findExistingDirectConversations(myUid, otherUid);

  if (existing.length > 1) {
    const merged = await mergeDuplicateConversationsForGroup(pairKey, existing);
    return merged.winnerId;
  }

  if (existing.length === 1) {
    const only = existing[0];
    if (only.data.pairKey !== pairKey) {
      await updateDoc(doc(db, 'conversations', only.id), {
        pairKey,
        participantIds: sortedParticipants,
      }).catch(() => {});
    }
    return only.id;
  }

  // 2. None exists -> atomically upsert using deterministic ID `dm_${sortedA}__${sortedB}`
  const ref = doc(db, 'conversations', canonicalId);
  try {
    await setDoc(
      ref,
      {
        type: 'direct',
        pairKey,
        title: otherDisplayName.slice(0, 80),
        isLocked,
        isHidden: false,
        chatTheme: 'gold',
        disappearingHours,
        participantIds: sortedParticipants,
        createdBy: myUid,
        lastMessagePreview: initialPreview.slice(0, 120),
        lastMessageSenderId: myUid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      },
      { merge: true },
    );
    return canonicalId;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // If Postgres unique index rejects a race-condition duplicate, re-query and reuse existing row
    if (/duplicate|unique|23505/i.test(msg)) {
      const retry = await findExistingDirectConversations(myUid, otherUid);
      if (retry.length > 0) {
        return pickWinningConversation(retry, canonicalId).id;
      }
    }
    throw err;
  }
}
