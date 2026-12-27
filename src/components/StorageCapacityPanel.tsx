import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Cloud,
  Database,
  Film,
  Image as ImageIcon,
  Music2,
  RefreshCw,
  Users,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { ensureSupabase } from '../lib/db';

const CLOUDINARY_TOTAL_GB = 25;
const CLOUDINARY_TOTAL_MB = CLOUDINARY_TOTAL_GB * 1024; // 25,600 MB
const SUPABASE_TOTAL_MB = 500;
const SUPABASE_TOTAL_KB = SUPABASE_TOTAL_MB * 1024; // 512,000 KB

const AVG_REEL_MB = 15;
const AVG_SONG_MB = 5;
const AVG_POST_PHOTO_MB = 2;
const AVG_STORY_VIDEO_MB = 15;
const AVG_STORY_PHOTO_MB = 2;
const AVG_ACCOUNT_KB = 50;

const WARN_THRESHOLD_PCT = 80;
const PAGE_SIZE = 1000;

interface LiveStorageStats {
  usersCount: number;
  postsCount: number;
  postPhotosCount: number;
  postVideosCount: number;
  reelsCount: number;
  reelVideosCount: number;
  reelImagesCount: number;
  storiesCount: number;
  storyPhotosCount: number;
  storyVideosCount: number;
  songsCount: number;
  totalDocuments: number;
  dbUsedBytes: number;
  lastUpdated: Date;
}

interface RawAppDocRow {
  collection: string;
  id: string;
  data: Record<string, unknown> | null;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (bytes >= 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

function formatMb(mb: number): string {
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

function getBarColor(pct: number): string {
  if (pct > WARN_THRESHOLD_PCT) return 'bg-red-500';
  if (pct >= 60) return 'bg-amber-500';
  return 'bg-[#C9A24B]';
}

function getPctTextColor(pct: number): string {
  if (pct > WARN_THRESHOLD_PCT) return 'text-red-500';
  if (pct >= 60) return 'text-amber-500';
  return 'text-[#C9A24B]';
}

export function StorageCapacityPanel() {
  const { isAdmin } = useAuth();
  const [stats, setStats] = useState<LiveStorageStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchLiveStats = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    setError('');
    try {
      const sb = await ensureSupabase();
      const encoder = new TextEncoder();

      // Exact live row count across app_documents
      const totalRes = await sb
        .from('app_documents')
        .select('id', { count: 'exact', head: true });
      if (totalRes.error) {
        throw new Error(totalRes.error.message);
      }
      const totalRowCount = totalRes.count ?? 0;

      // Paginate through all live app_documents so counts and DB size are exact (no truncation)
      let dbUsedBytes = 0;
      let usersCount = 0;
      let postsCount = 0;
      let postPhotosCount = 0;
      let postVideosCount = 0;
      let reelsCount = 0;
      let reelVideosCount = 0;
      let reelImagesCount = 0;
      let storiesCount = 0;
      let storyPhotosCount = 0;
      let storyVideosCount = 0;
      let songsCount = 0;
      let fetchedRows = 0;

      for (let from = 0; ; from += PAGE_SIZE) {
        const to = from + PAGE_SIZE - 1;
        const { data, error: pageErr } = await sb
          .from('app_documents')
          .select('collection,id,data')
          .range(from, to);

        if (pageErr) {
          throw new Error(pageErr.message);
        }

        const rows = (data as RawAppDocRow[]) || [];
        if (rows.length === 0) break;
        fetchedRows += rows.length;

        for (const row of rows) {
          dbUsedBytes += encoder.encode(JSON.stringify(row)).length;
          const payload = row.data || {};

          if (row.collection === 'profiles') {
            usersCount += 1;
          } else if (row.collection === 'posts') {
            postsCount += 1;
            const mediaUrls = Array.isArray(payload.mediaUrls)
              ? payload.mediaUrls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
              : [];
            const postType = typeof payload.postType === 'string' ? payload.postType : '';
            if (postType === 'video') {
              postVideosCount += Math.max(1, mediaUrls.length);
            } else {
              postPhotosCount += mediaUrls.length;
            }
          } else if (row.collection === 'reels') {
            reelsCount += 1;
            const mediaType = typeof payload.mediaType === 'string' ? payload.mediaType : 'video';
            if (mediaType === 'image') {
              reelImagesCount += 1;
            } else {
              reelVideosCount += 1;
            }
          } else if (row.collection === 'stories') {
            storiesCount += 1;
            const storyType = typeof payload.storyType === 'string' ? payload.storyType : '';
            const hasMedia =
              typeof payload.mediaUrl === 'string' && payload.mediaUrl.trim().length > 0;
            if (storyType === 'video' && hasMedia) {
              storyVideosCount += 1;
            } else if (storyType === 'photo' && hasMedia) {
              storyPhotosCount += 1;
            }
          } else if (row.collection === 'audio_tracks') {
            songsCount += 1;
          }
        }

        if (rows.length < PAGE_SIZE) break;
      }

      setStats({
        usersCount,
        postsCount,
        postPhotosCount,
        postVideosCount,
        reelsCount,
        reelVideosCount,
        reelImagesCount,
        storiesCount,
        storyPhotosCount,
        storyVideosCount,
        songsCount,
        totalDocuments: Math.max(totalRowCount, fetchedRows),
        dbUsedBytes,
        lastUpdated: new Date(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch live storage data from Supabase.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void fetchLiveStats();
  }, [fetchLiveStats]);

  if (!isAdmin) return null;

  // Cloudinary live usage estimate based on actual Supabase media counts
  const reelsUsedMb = stats
    ? stats.reelVideosCount * AVG_REEL_MB + stats.reelImagesCount * AVG_POST_PHOTO_MB
    : 0;
  const songsUsedMb = stats ? stats.songsCount * AVG_SONG_MB : 0;
  const postPhotosUsedMb = stats ? stats.postPhotosCount * AVG_POST_PHOTO_MB : 0;
  const postVideosUsedMb = stats ? stats.postVideosCount * AVG_REEL_MB : 0;
  const storyMediaUsedMb = stats
    ? stats.storyVideosCount * AVG_STORY_VIDEO_MB + stats.storyPhotosCount * AVG_STORY_PHOTO_MB
    : 0;

  const cloudinaryUsedMb =
    reelsUsedMb + songsUsedMb + postPhotosUsedMb + postVideosUsedMb + storyMediaUsedMb;
  const cloudinaryRemainingMb = Math.max(0, CLOUDINARY_TOTAL_MB - cloudinaryUsedMb);
  const cloudinaryPct = Math.min(100, (cloudinaryUsedMb / CLOUDINARY_TOTAL_MB) * 100);

  // Supabase live DB size measured directly from live app_documents JSON bytes
  const dbUsedKb = stats ? stats.dbUsedBytes / 1024 : 0;
  const dbUsedMb = dbUsedKb / 1024;
  const supabaseRemainingKb = Math.max(0, SUPABASE_TOTAL_KB - dbUsedKb);
  const supabaseRemainingMb = supabaseRemainingKb / 1024;
  const supabasePct = Math.min(100, (dbUsedKb / SUPABASE_TOTAL_KB) * 100);

  // Remaining capacity estimates using requested averages
  const remainingReels = Math.floor(cloudinaryRemainingMb / AVG_REEL_MB);
  const remainingSongs = Math.floor(cloudinaryRemainingMb / AVG_SONG_MB);
  const remainingPostPhotos = Math.floor(cloudinaryRemainingMb / AVG_POST_PHOTO_MB);
  const remainingAccounts = Math.floor(supabaseRemainingKb / AVG_ACCOUNT_KB);

  const isCloudinaryWarning = cloudinaryPct > WARN_THRESHOLD_PCT;
  const isSupabaseWarning = supabasePct > WARN_THRESHOLD_PCT;
  const showWarning = Boolean(stats && (isCloudinaryWarning || isSupabaseWarning));

  return (
    <div className="space-y-5">
      {/* Header Bar */}
      <div className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#111114] p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#C9A24B]/15 border border-[#C9A24B]/40 flex items-center justify-center text-[#C9A24B]">
            <Database className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold">Storage &amp; Capacity</h2>
            <p className="text-xs text-neutral-500">
              Live Supabase counts se real-time Cloudinary &amp; Database capacity calculation
              {stats ? ` · Updated ${stats.lastUpdated.toLocaleTimeString()}` : ''}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void fetchLiveStats()}
          disabled={loading}
          className="px-3.5 py-2 rounded-lg border border-neutral-200 dark:border-neutral-800 text-xs font-medium inline-flex items-center gap-1.5 hover:border-[#C9A24B] disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          {loading ? 'Refreshing…' : 'Refresh Live Data'}
        </button>
      </div>

      {/* 80% Full Red Warning Banner */}
      {showWarning && (
        <div
          role="alert"
          className="rounded-2xl border border-red-500/50 bg-red-500/10 p-4 flex items-start gap-3 text-red-600 dark:text-red-400"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <p className="text-sm font-bold">Storage Full hone wala hai</p>
            <p>
              {isCloudinaryWarning &&
                `Cloudinary usage ${cloudinaryPct.toFixed(1)}% ho chuka hai (80% limit cross). `}
              {isSupabaseWarning &&
                `Supabase Database usage ${supabasePct.toFixed(1)}% ho chuka hai (80% limit cross). `}
              Plan upgrade karein ya purana unused media delete karein.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs text-red-500 flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {loading && !stats ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {[0, 1].map((i) => (
            <div
              key={i}
              className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#111114] p-5 h-52 animate-pulse"
            />
          ))}
        </div>
      ) : stats ? (
        <>
          {/* 1. CLOUDINARY & 2. SUPABASE Cards */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* CLOUDINARY (Total 25 GB Free) */}
            <section
              className={`rounded-2xl border bg-white dark:bg-[#111114] p-5 space-y-4 ${
                isCloudinaryWarning
                  ? 'border-red-500/60'
                  : 'border-neutral-200 dark:border-neutral-800'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-sky-500/10 text-sky-500 flex items-center justify-center">
                    <Cloud className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold">Cloudinary Media Storage</h3>
                    <p className="text-[11px] text-neutral-500">Total {CLOUDINARY_TOTAL_GB} GB Free Plan</p>
                  </div>
                </div>
                <span className={`font-mono text-lg font-bold tabular-nums ${getPctTextColor(cloudinaryPct)}`}>
                  {cloudinaryPct.toFixed(2)}%
                </span>
              </div>

              {/* Progress Bar */}
              <div className="space-y-1.5">
                <div className="h-3 w-full rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${getBarColor(cloudinaryPct)}`}
                    style={{ width: `${Math.max(cloudinaryUsedMb > 0 ? 1.5 : 0, cloudinaryPct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                  <span className="text-neutral-600 dark:text-neutral-300">
                    Used: <strong>{formatMb(cloudinaryUsedMb)}</strong>
                  </span>
                  <span className="text-emerald-600 dark:text-emerald-400">
                    Bacha hai: <strong>{formatMb(cloudinaryRemainingMb)}</strong>
                  </span>
                </div>
              </div>

              {/* Live Media Counts */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-1">
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3">
                  <p className="text-[11px] text-neutral-500">Total Reels</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {stats.reelsCount.toLocaleString()}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">{formatMb(reelsUsedMb)}</p>
                </div>
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3">
                  <p className="text-[11px] text-neutral-500">Total Posts</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {stats.postsCount.toLocaleString()}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">
                    {formatMb(postPhotosUsedMb + postVideosUsedMb)}
                  </p>
                </div>
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3">
                  <p className="text-[11px] text-neutral-500">Total Photos</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {(stats.postPhotosCount + stats.reelImagesCount + stats.storyPhotosCount).toLocaleString()}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">
                    {stats.postPhotosCount} post · {stats.storyPhotosCount} story
                  </p>
                </div>
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3">
                  <p className="text-[11px] text-neutral-500">Total Songs</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {stats.songsCount.toLocaleString()}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">{formatMb(songsUsedMb)}</p>
                </div>
              </div>

              <p className="text-[11px] text-neutral-500">
                Stories: {stats.storiesCount.toLocaleString()} ({stats.storyVideosCount} video,{' '}
                {stats.storyPhotosCount} photo) · Estimated from live Supabase media counts.
              </p>
            </section>

            {/* SUPABASE (Total 500 MB Database) */}
            <section
              className={`rounded-2xl border bg-white dark:bg-[#111114] p-5 space-y-4 ${
                isSupabaseWarning
                  ? 'border-red-500/60'
                  : 'border-neutral-200 dark:border-neutral-800'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
                    <Database className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-semibold">Supabase Database</h3>
                    <p className="text-[11px] text-neutral-500">Total {SUPABASE_TOTAL_MB} MB Database Limit</p>
                  </div>
                </div>
                <span className={`font-mono text-lg font-bold tabular-nums ${getPctTextColor(supabasePct)}`}>
                  {supabasePct.toFixed(3)}%
                </span>
              </div>

              {/* Progress Bar */}
              <div className="space-y-1.5">
                <div className="h-3 w-full rounded-full bg-neutral-100 dark:bg-neutral-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${getBarColor(supabasePct)}`}
                    style={{ width: `${Math.max(stats.dbUsedBytes > 0 ? 1.5 : 0, supabasePct)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                  <span className="text-neutral-600 dark:text-neutral-300">
                    Used: <strong>{formatBytes(stats.dbUsedBytes)}</strong>
                  </span>
                  <span className="text-emerald-600 dark:text-emerald-400">
                    Bacha hai: <strong>{supabaseRemainingMb.toFixed(2)} MB</strong>
                  </span>
                </div>
              </div>

              {/* Live DB Stats */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3">
                  <p className="text-[11px] text-neutral-500">Total Accounts / Users</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {stats.usersCount.toLocaleString()}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">
                    ~{((stats.usersCount * AVG_ACCOUNT_KB) / 1024).toFixed(2)} MB avg
                  </p>
                </div>
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3">
                  <p className="text-[11px] text-neutral-500">Total DB Records</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {stats.totalDocuments.toLocaleString()}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">app_documents rows</p>
                </div>
                <div className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-3 col-span-2 sm:col-span-1">
                  <p className="text-[11px] text-neutral-500">Live Payload Size</p>
                  <p className="font-mono text-lg font-semibold tabular-nums mt-0.5">
                    {dbUsedMb >= 1 ? `${dbUsedMb.toFixed(2)} MB` : `${dbUsedKb.toFixed(1)} KB`}
                  </p>
                  <p className="text-[10px] text-neutral-500 mt-0.5">exact JSON bytes</p>
                </div>
              </div>

              <p className="text-[11px] text-neutral-500">
                Measured directly from live Supabase <span className="font-mono">app_documents</span> table records (excludes Postgres internal WAL/index overhead).
              </p>
            </section>
          </div>

          {/* 3. KITNA AUR BAN SAKTA HAI */}
          <section className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#111114] p-5 space-y-4">
            <div>
              <h3 className="text-sm font-semibold">Kitna Aur Ban Sakta Hai</h3>
              <p className="text-xs text-neutral-500 mt-0.5">
                Bache hue {formatMb(cloudinaryRemainingMb)} Cloudinary &amp; {supabaseRemainingMb.toFixed(2)} MB Supabase space ke hisaab se (har category alag-alag max capacity):
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  icon: Film,
                  label: 'Aur Reels ban sakti hai',
                  count: remainingReels,
                  avg: `Avg 1 Reel = ${AVG_REEL_MB} MB`,
                  source: 'Cloudinary space se',
                  accent: 'text-[#C9A24B] bg-[#C9A24B]/10',
                },
                {
                  icon: Music2,
                  label: 'Aur Songs ban sakte hai',
                  count: remainingSongs,
                  avg: `Avg 1 Song = ${AVG_SONG_MB} MB`,
                  source: 'Cloudinary space se',
                  accent: 'text-purple-500 bg-purple-500/10',
                },
                {
                  icon: ImageIcon,
                  label: 'Aur Posts ban sakte hai',
                  count: remainingPostPhotos,
                  avg: `Avg 1 Post Photo = ${AVG_POST_PHOTO_MB} MB`,
                  source: 'Cloudinary space se',
                  accent: 'text-sky-500 bg-sky-500/10',
                },
                {
                  icon: Users,
                  label: 'Aur Accounts ban sakte hai',
                  count: remainingAccounts,
                  avg: `Avg 1 Account = ${AVG_ACCOUNT_KB} KB`,
                  source: 'Supabase DB space se',
                  accent: 'text-emerald-500 bg-emerald-500/10',
                },
              ].map((card) => {
                const Icon = card.icon;
                return (
                  <div
                    key={card.label}
                    className="rounded-xl border border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-[#18181D] p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <div className={`w-9 h-9 rounded-lg flex items-center justify-center ${card.accent}`}>
                        <Icon className="w-4 h-4" />
                      </div>
                      <span className="text-[10px] font-medium text-neutral-500">{card.source}</span>
                    </div>
                    <div>
                      <p className="font-mono text-2xl font-bold tabular-nums">
                        {card.count.toLocaleString()}
                      </p>
                      <p className="text-xs font-medium text-neutral-700 dark:text-neutral-200 mt-0.5">
                        {card.label}
                      </p>
                    </div>
                    <p className="text-[11px] text-neutral-500 border-t border-neutral-200 dark:border-neutral-800 pt-2">
                      {card.avg}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
