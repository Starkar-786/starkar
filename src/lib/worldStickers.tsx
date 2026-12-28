import React from 'react';
import { Coffee, Crown, Flame, Sparkles, Target, Trophy, Users, Zap } from 'lucide-react';

export type EmojiCategoryId = 'starkar' | 'smile' | 'gaming' | 'love' | 'fire';

export const EMOJI_CATEGORIES: Array<{ id: EmojiCategoryId; label: string; icon: string }> = [
  { id: 'starkar', label: 'Starkar', icon: '★' },
  { id: 'smile', label: 'Smile', icon: '😂' },
  { id: 'gaming', label: 'Gaming', icon: '🎮' },
  { id: 'love', label: 'Love', icon: '❤️' },
  { id: 'fire', label: 'Fire', icon: '🔥' },
];

/** 120+ categorized emojis across Smile, Gaming, Love, and Fire */
export const EMOJI_BY_CATEGORY: Record<Exclude<EmojiCategoryId, 'starkar'>, string[]> = {
  smile: [
    '😀', '😃', '😄', '😁', '😆', '😅', '🤣', '😂',
    '🙂', '🙃', '😉', '😊', '😇', '🥰', '😍', '🤩',
    '😘', '😗', '😚', '😋', '😛', '😜', '🤪', '😝',
    '🤑', '🤗', '🤭', '🤫', '🤔', '🤐', '🤨', '😐',
    '😑', '😶', '😏', '😒', '🙄', '😬', '😌', '😔',
    '😪', '😴', '😷', '😎', '🤓', '🧐', '🥳', '😭',
  ],
  gaming: [
    '🎮', '🕹️', '👾', '🎯', '🏆', '🥇', '🥈', '🥉',
    '⚔️', '🛡️', '🔫', '💣', '🧨', '🗡️', '🏹', '🪓',
    '💀', '☠️', '🤖', '👻', '🧠', '⚡', '🎲', '♟️',
    '🃏', '🎴', '🧩', '🚀', '🛸', '🎧', '🎤', '🔊',
  ],
  love: [
    '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
    '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖',
    '💘', '💝', '💟', '♥️', '🫶', '🤝', '🫂', '🤗',
    '💋', '🌹', '🥀', '🌺', '🌸', '💐', '✨', '🌟',
  ],
  fire: [
    '🔥', '💥', '💢', '💯', '👑', '💎', '💰', '💸',
    '💵', '🪙', '🤑', '🎉', '🎊', '🥂', '🍾', '🎆',
    '🎇', '⭐', '🌠', '☀️', '⚡', '☄️', '🌪️', '😈',
    '👿', '😤', '😡', '🤬', '🫡', '👏', '🙌', '☕',
  ],
};

export interface StarkarSticker {
  id: string;
  label: string;
  gradient: string;
  border: string;
}

export const STARKAR_STICKERS: StarkarSticker[] = [
  { id: 'starkar_logo', label: 'Starkar', gradient: 'from-[#2A220F] via-[#17130A] to-[#0B0B0E]', border: 'border-[#C9A24B]' },
  { id: 'starkar_crown', label: 'Crown', gradient: 'from-amber-500/25 via-yellow-500/15 to-[#121216]', border: 'border-amber-400/70' },
  { id: 'starkar_squad', label: 'Squad', gradient: 'from-emerald-500/25 via-teal-500/10 to-[#121216]', border: 'border-emerald-400/70' },
  { id: 'starkar_fire', label: 'OP Fire', gradient: 'from-orange-500/25 via-red-500/15 to-[#121216]', border: 'border-orange-400/70' },
  { id: 'starkar_trophy', label: 'Champ', gradient: 'from-yellow-500/25 via-amber-500/15 to-[#121216]', border: 'border-yellow-400/70' },
  { id: 'starkar_chai', label: 'Chai', gradient: 'from-amber-700/30 via-orange-500/15 to-[#121216]', border: 'border-amber-500/70' },
];

export interface StarkarGif {
  id: string;
  title: string;
  subtitle: string;
  gradient: string;
  accent: string;
  ring: string;
}

export const STARKAR_GIFS: StarkarGif[] = [
  {
    id: 'gg',
    title: 'GG',
    subtitle: 'Good Game!',
    gradient: 'from-emerald-600 via-teal-500 to-cyan-500',
    accent: 'text-emerald-100',
    ring: 'border-emerald-300/60',
  },
  {
    id: 'op',
    title: 'OP',
    subtitle: 'Overpowered!',
    gradient: 'from-amber-500 via-orange-500 to-red-600',
    accent: 'text-amber-100',
    ring: 'border-amber-300/60',
  },
  {
    id: 'nice_shot',
    title: 'Nice Shot',
    subtitle: 'Bullseye Aim!',
    gradient: 'from-sky-500 via-blue-600 to-indigo-600',
    accent: 'text-sky-100',
    ring: 'border-sky-300/60',
  },
  {
    id: 'hara_diya',
    title: 'Hara Diya',
    subtitle: 'Easy Victory!',
    gradient: 'from-rose-600 via-pink-500 to-amber-500',
    accent: 'text-rose-100',
    ring: 'border-rose-300/60',
  },
  {
    id: 'chai_peelo',
    title: 'Chai Peelo',
    subtitle: 'Break Time!',
    gradient: 'from-amber-700 via-amber-500 to-yellow-400',
    accent: 'text-amber-50',
    ring: 'border-yellow-200/60',
  },
  {
    id: 'clutch',
    title: 'Clutch!',
    subtitle: 'Pro Move!',
    gradient: 'from-violet-600 via-purple-500 to-fuchsia-500',
    accent: 'text-purple-100',
    ring: 'border-purple-300/60',
  },
  {
    id: 'legend',
    title: 'Legend',
    subtitle: 'MVP Mode!',
    gradient: 'from-[#9B731E] via-[#C9A24B] to-[#F3DC96]',
    accent: 'text-[#09090B]',
    ring: 'border-yellow-200/70',
  },
  {
    id: 'wait_karo',
    title: 'Wait Karo',
    subtitle: '1 Min BRB!',
    gradient: 'from-slate-600 via-zinc-600 to-neutral-800',
    accent: 'text-neutral-100',
    ring: 'border-neutral-400/50',
  },
];

export function StarkarStickerBadge({
  stickerId,
  size = 'sm',
}: {
  stickerId: string;
  size?: 'sm' | 'lg';
}) {
  const sticker = STARKAR_STICKERS.find((s) => s.id === stickerId) || STARKAR_STICKERS[0];
  const dims = size === 'lg' ? 'w-16 h-16 rounded-2xl' : 'w-11 h-11 rounded-xl';
  const iconDims = size === 'lg' ? 'w-7 h-7' : 'w-5 h-5';

  const icon = (() => {
    switch (sticker.id) {
      case 'starkar_logo':
        return (
          <svg viewBox="0 0 36 36" className={iconDims} aria-hidden="true">
            <path
              d="M18 3l4.2 9.4L32 14l-7.2 6.8L26.6 31 18 25.8 9.4 31l1.8-10.2L4 14l9.8-1.6L18 3z"
              fill="#E7C97A"
              stroke="#C9A24B"
              strokeWidth="1.2"
            />
            <text
              x="18"
              y="22.5"
              textAnchor="middle"
              fontSize="13"
              fontWeight="800"
              fill="#09090B"
            >
              S
            </text>
          </svg>
        );
      case 'starkar_crown':
        return <Crown className={`${iconDims} text-amber-400`} />;
      case 'starkar_squad':
        return <Users className={`${iconDims} text-emerald-400`} />;
      case 'starkar_fire':
        return <Flame className={`${iconDims} text-orange-400`} />;
      case 'starkar_trophy':
        return <Trophy className={`${iconDims} text-yellow-400`} />;
      case 'starkar_chai':
        return <Coffee className={`${iconDims} text-amber-300`} />;
      default:
        return <Sparkles className={`${iconDims} text-[#E7C97A]`} />;
    }
  })();

  return (
    <div
      className={`${dims} bg-gradient-to-br ${sticker.gradient} border ${sticker.border} flex flex-col items-center justify-center gap-0.5 shadow-md`}
    >
      {icon}
      {size === 'lg' && (
        <span className="text-[9px] font-bold tracking-wider uppercase text-[#E7C97A]">
          {sticker.label}
        </span>
      )}
    </div>
  );
}

export function StarkarGifCard({
  gifId,
  compact = false,
}: {
  gifId: string;
  compact?: boolean;
}) {
  const gif = STARKAR_GIFS.find((g) => g.id === gifId) || STARKAR_GIFS[0];

  const icon = (() => {
    switch (gif.id) {
      case 'gg':
        return <Trophy className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      case 'op':
        return <Flame className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      case 'nice_shot':
        return <Target className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      case 'hara_diya':
        return <Crown className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      case 'chai_peelo':
        return <Coffee className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      case 'clutch':
        return <Zap className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      case 'legend':
        return <Sparkles className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
      default:
        return <Sparkles className={compact ? 'w-4 h-4' : 'w-6 h-6'} />;
    }
  })();

  return (
    <div
      className={`relative overflow-hidden rounded-2xl bg-gradient-to-br ${gif.gradient} border ${gif.ring} ${gif.accent} ${
        compact ? 'px-3 py-2.5 min-w-[100px]' : 'px-5 py-3.5 min-w-[168px]'
      } shadow-lg flex items-center justify-center gap-2`}
    >
      <span className="absolute top-1.5 right-2 text-[8px] font-black tracking-widest uppercase opacity-75">
        GIF
      </span>
      <span className="absolute -left-2 -bottom-2 w-8 h-8 rounded-full bg-white/20 animate-ping pointer-events-none" />
      <span className="relative z-10 animate-bounce shrink-0">{icon}</span>
      <div className="relative z-10 text-left leading-tight">
        <p className={`${compact ? 'text-xs' : 'text-lg'} font-black tracking-wide uppercase`}>
          {gif.title}
        </p>
        <p className={`${compact ? 'text-[9px]' : 'text-[10px]'} font-semibold opacity-85`}>
          {gif.subtitle}
        </p>
      </div>
    </div>
  );
}
