export type CaptionStyle = 'Funny' | 'Emotional' | 'Attitude' | 'Love' | 'Trending';

export interface GeneratedCaptionOption {
  id: string;
  style: CaptionStyle;
  emoji: string;
  text: string;
  hashtags: string[];
  fullCaption: string;
}

export interface LocalCaptionContext {
  seed?: string;
  location?: string;
  audioTitle?: string;
  mediaType?: 'image' | 'video';
  mode?: 'post' | 'reel' | 'story';
  aspectRatio?: '9:16' | '16:9';
  language?: string;
  seedOffset?: number;
}

interface KeywordPack {
  keywords: string[];
  tags: string[];
  topicLabel: string;
}

const KEYWORD_PACKS: KeywordPack[] = [
  {
    keywords: ['travel', 'trip', 'mountain', 'beach', 'sunset', 'view', 'tour', 'ghoom', 'safar', 'city', 'night', 'road', 'sky'],
    tags: ['#TravelReels', '#Wanderlust', '#Safar', '#ExploreIndia'],
    topicLabel: 'safar',
  },
  {
    keywords: ['gym', 'workout', 'fitness', 'body', 'run', 'train', 'hardwork', 'muscle', 'health'],
    tags: ['#FitnessReels', '#GymLife', '#NoExcuses', '#Discipline'],
    topicLabel: 'mehnat',
  },
  {
    keywords: ['food', 'chai', 'coffee', 'khana', 'recipe', 'eat', 'biryani', 'pizza', 'sweet', 'tea'],
    tags: ['#FoodieReels', '#DesiFood', '#ChaiLover', '#FoodVibes'],
    topicLabel: 'taste',
  },
  {
    keywords: ['love', 'pyar', 'pyaar', 'dil', 'ishq', 'heart', 'miss', 'jaan', 'yaad', 'couple', 'forever', 'romance'],
    tags: ['#LoveReels', '#DilKiBaat', '#Feelings', '#ForeverVibes'],
    topicLabel: 'dil',
  },
  {
    keywords: ['music', 'song', 'gaana', 'dance', 'beat', 'vibe', 'sing', 'rap', 'concert', 'dj'],
    tags: ['#MusicReels', '#VibeCheck', '#BeatDrop', '#TrendingAudio'],
    topicLabel: 'vibe',
  },
  {
    keywords: ['fashion', 'style', 'look', 'outfit', 'dress', 'drip', 'fit', 'shoot', 'photo', 'model', 'black', 'gold'],
    tags: ['#StyleReels', '#OOTD', '#Lookbook', '#Aesthetic'],
    topicLabel: 'style',
  },
  {
    keywords: ['friend', 'dost', 'yaar', 'bhai', 'bro', 'squad', 'party', 'fun', 'gang', 'masti'],
    tags: ['#Dost', '#SquadGoals', '#Yaari', '#MastiTime'],
    topicLabel: 'yaari',
  },
  {
    keywords: ['sad', 'alone', 'breakup', 'dard', 'khamoshi', 'raat', 'aansu', 'tanhai', 'move on'],
    tags: ['#EmotionalReels', '#DeepLines', '#Relatable', '#LateNightThoughts'],
    topicLabel: 'khamoshi',
  },
];

const FUNNY_TEMPLATES: Array<(ctx: ResolvedCtx) => string> = [
  (c) => `Camera on hote hi serious acting nikal jati hai${c.topicHint}. Asli halat to sirf doston ko pata hai!`,
  (c) => `Plan tha normal video banane ka${c.locHint}, par overconfidence ne phir reel banwa di.`,
  (c) => `Log poochte hain itna glow kaise aata hai? Bas neend puri mat karo aur filter pe bharosa rakho${c.topicHint}!`,
  (c) => `Mera mood aur Wi-Fi dono ka bharosa nahi${c.locHint} — kabhi full speed, kabhi seedha silent.`,
  (c) => `Aaj socha tha kuch kaam ki baat karunga${c.topicHint}, par reel banate hi idea bhool gaya!`,
];

const EMOTIONAL_TEMPLATES: Array<(ctx: ResolvedCtx) => string> = [
  (c) => `Kuch lamhe camera me nahi, seedha dil me qaid hote hain${c.locHint}. Waqt badal jata hai, ehsaas wahi rehte hain.`,
  (c) => `Har muskurahat ke peeche ek kahani hoti hai${c.topicHint} — kuch log samajh jate hain, kuch sirf dekh kar guzar jate hain.`,
  (c) => `Khamoshi bhi bahut kuch kehti hai${c.locHint}, bas sunne wala apna hona chahiye.`,
  (c) => `Jo log bina shor ke saath dete hain, unki jagah hamesha sabse upar hoti hai${c.topicHint}.`,
  (c) => `Zindagi ki bhaag-daud me kabhi-kabhi bas ek chhota sa sukoon ka pal hi kaafi hota hai${c.locHint}.`,
];

const ATTITUDE_TEMPLATES: Array<(ctx: ResolvedCtx) => string> = [
  (c) => `Hum waqt ke nahi, khud ke rules pe chalte hain${c.locHint}. Na kisi se compare, na kisi ka dare.`,
  (c) => `Shant hoon iska matlab kamzor nahi — jab waqt aata hai, kaam khud bolta hai${c.topicHint}.`,
  (c) => `Crowd me khade hona meri aadat nahi, alag pehchan banana hi mera style hai.`,
  (c) => `Log jalte hain kyunki hum shine karte hain bina kisi shortcut ke${c.locHint}.`,
  (c) => `Level sabka niklega, par apna game hamesha top pe rahega${c.topicHint}.`,
];

const LOVE_TEMPLATES: Array<(ctx: ResolvedCtx) => string> = [
  (c) => `Tere saath har simple sa din bhi ek khoobsurat yaad ban jata hai${c.locHint}.`,
  (c) => `Sab kuch mil jaye zaroori nahi, bas tera saath aur teri muskaan hi kaafi hai.`,
  (c) => `Dil ki sabse pyari jagah aaj bhi wahi hai, jahan tera naam liya jata hai${c.topicHint}.`,
  (c) => `Dooriyan chahe jitni bhi hon, asli pyaar hamesha ehsaas se kareeb rehta hai${c.locHint}.`,
  (c) => `Hazaar chehron ke beech bhi nazar sirf tum pe hi jaake rukti hai.`,
];

const TRENDING_TEMPLATES: Array<(ctx: ResolvedCtx) => string> = [
  (c) => `Wait for the end${c.locHint} — is ${c.mediaWord} ki vibe bilkul alag level ki hai! Comment me rate karo 1-10.`,
  (c) => `POV: Jab ${c.audioHint}baj raha ho aur frame bilkul cinematic ban jaye${c.locHint}. Save karke rakh lo!`,
  (c) => `Simple frame, pure energy, zero noise${c.topicHint}. Batao sabse zyada kaunsa part pasand aaya?`,
  (c) => `Abhi tak ye reel aapke feed me nahi aayi thi? Chalo ab dekh hi li to ek share banta hai${c.locHint}!`,
  (c) => `New drop live${c.locHint} — clean vibe, sharp framing${c.ratioTag}. Apne bestie ko tag karo!`,
];

interface ResolvedCtx {
  topicHint: string;
  locHint: string;
  audioHint: string;
  mediaWord: string;
  ratioTag: string;
}

const STYLE_TAGS: Record<CaptionStyle, string[]> = {
  Funny: ['#FunnyReels', '#Comedy', '#Relatable', '#HasnaZarooriHai'],
  Emotional: ['#Emotional', '#DeepThoughts', '#DilKiBaat', '#Feelings'],
  Attitude: ['#Attitude', '#BossVibes', '#Swag', '#SelfMade'],
  Love: ['#Love', '#RomanticReels', '#Pyaar', '#HeartTouching'],
  Trending: ['#Trending', '#ViralReels', '#ExplorePage', '#ForYou'],
};

const STYLE_META: Array<{
  style: CaptionStyle;
  emoji: string;
  templates: Array<(ctx: ResolvedCtx) => string>;
}> = [
  { style: 'Funny', emoji: '😂', templates: FUNNY_TEMPLATES },
  { style: 'Emotional', emoji: '🥺', templates: EMOTIONAL_TEMPLATES },
  { style: 'Attitude', emoji: '🔥', templates: ATTITUDE_TEMPLATES },
  { style: 'Love', emoji: '❤️', templates: LOVE_TEMPLATES },
  { style: 'Trending', emoji: '✨', templates: TRENDING_TEMPLATES },
];

function cleanTopicText(raw: string): string {
  return raw
    .replace(/#[\p{L}\p{N}_]+/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildLocationTag(location: string): string | null {
  const cleaned = location.replace(/[^a-zA-Z0-9\s]/g, '').trim();
  if (!cleaned) return null;
  const camel = cleaned
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join('');
  return camel ? `#${camel}` : null;
}

/**
 * Generates 5 ready-to-use captions (Funny, Emotional, Attitude, Love, Trending)
 * completely locally inside the app — zero external API calls, zero network failures.
 */
export function generateLocalCaptions(context: LocalCaptionContext): GeneratedCaptionOption[] {
  const cleanedSeed = cleanTopicText(context.seed || '');
  const loc = (context.location || '').trim();
  const audioRaw = (context.audioTitle || '').split('·')[0].trim();
  const mediaWord = context.mediaType === 'image' ? 'frame' : context.mode === 'reel' ? 'reel' : 'post';

  const haystack = `${cleanedSeed} ${loc} ${audioRaw}`.toLowerCase();
  const matchedPack = KEYWORD_PACKS.find((pack) =>
    pack.keywords.some((kw) => haystack.includes(kw)),
  );

  // Extract a short readable topic hint from user's caption if provided
  const shortSeed = cleanedSeed.length > 0 && cleanedSeed.length <= 28 ? cleanedSeed : '';
  const topicHint = shortSeed
    ? ` (${shortSeed})`
    : matchedPack
      ? ` — ${matchedPack.topicLabel} wali vibe`
      : '';
  const locHint = loc ? ` (${loc})` : '';
  const audioHint = audioRaw ? `"${audioRaw.slice(0, 28)}" ` : 'trending track ';
  const ratioTag = context.aspectRatio === '16:9' ? ' & widescreen look' : '';

  const resolved: ResolvedCtx = {
    topicHint,
    locHint,
    audioHint,
    mediaWord,
    ratioTag,
  };

  const offset = Math.abs(Math.floor(context.seedOffset ?? 0));
  const locTag = buildLocationTag(loc);
  const modeTag = context.mode === 'reel' ? '#STARKARReels' : '#STARKAR';

  return STYLE_META.map((meta, idx) => {
    const templateIndex = (offset + idx) % meta.templates.length;
    const text = meta.templates[templateIndex](resolved);

    const tagSet = new Set<string>([modeTag, ...STYLE_TAGS[meta.style]]);
    if (matchedPack) {
      matchedPack.tags.slice(0, 2).forEach((t) => tagSet.add(t));
    }
    if (locTag) tagSet.add(locTag);

    const hashtags = Array.from(tagSet).slice(0, 6);
    const fullCaption = `${text}\n\n${hashtags.join(' ')}`;

    return {
      id: `${meta.style.toLowerCase()}-${templateIndex}-${offset}`,
      style: meta.style,
      emoji: meta.emoji,
      text,
      hashtags,
      fullCaption,
    };
  });
}
