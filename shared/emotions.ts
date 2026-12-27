// Emotion tags. A person writes them in square brackets and each voice engine acts on them
// as well as it can. Shared, because the website and the Worker must count the same text.
import type { ProviderId } from './voices';

export type Mood =
  | 'neutral'
  | 'happy'
  | 'excited'
  | 'sad'
  | 'angry'
  | 'calm'
  | 'serious'
  | 'whisper';
export type Effect = 'pause' | 'longPause' | 'laugh' | 'sigh';

/** 'acted' by the voice itself, 'imitated' with speed and volume, or not at all. */
export const EMOTION_SUPPORT: Record<ProviderId, 'acted' | 'imitated' | 'none'> = {
  gemini: 'acted',
  piper: 'imitated',
  google: 'imitated',
  fpt: 'none',
};

interface Names {
  en: string;
  vi: string;
  also?: string[];
}

interface MoodStyle extends Names {
  /** For voices that take directions in words. */
  style: string;
  // For voices that can only be adjusted.
  speed: number;
  /** Semitones. */
  pitch: number;
  volume: number;
  /** Seconds of silence after each sentence. */
  pause: number;
  /** How much the delivery varies. */
  variation: number;
}

const mood = (
  names: Names,
  style: string,
  [speed, pitch, volume, pause, variation]: [number, number, number, number, number],
): MoodStyle => ({ ...names, style, speed, pitch, volume, pause, variation });

export const MOODS: Record<Mood, MoodStyle> = {
  happy: mood(
    { en: 'happy', vi: 'vui', also: ['vui vẻ'] },
    'happy, warm and smiling',
    [1.05, 1, 1.05, 0.18, 1.1],
  ),
  excited: mood(
    { en: 'excited', vi: 'hào hứng', also: ['phấn khích'] },
    'excited and energetic',
    [1.15, 2, 1.15, 0.12, 1.2],
  ),
  sad: mood({ en: 'sad', vi: 'buồn' }, 'sad and subdued', [0.85, -1.5, 0.75, 0.45, 0.85]),
  angry: mood(
    { en: 'angry', vi: 'giận', also: ['tức giận'] },
    'angry and forceful',
    [1.08, -0.5, 1.2, 0.15, 1.15],
  ),
  calm: mood(
    { en: 'calm', vi: 'nhẹ nhàng', also: ['bình tĩnh'] },
    'calm and soothing',
    [0.9, -0.5, 0.85, 0.4, 0.8],
  ),
  serious: mood({ en: 'serious', vi: 'nghiêm túc' }, 'serious and firm', [0.95, -1, 1, 0.3, 0.85]),
  whisper: mood({ en: 'whisper', vi: 'thì thầm' }, 'whispering', [0.9, 0, 0.4, 0.3, 0.7]),
  neutral: mood(
    { en: 'neutral', vi: 'bình thường', also: ['normal'] },
    '',
    [1, 0, 1, 0.2, 1],
  ),
};

interface EffectStyle extends Names {
  /** Silence, for voices that cannot make the sound itself. */
  seconds: number;
  /** For voices that can. */
  inline: string;
}

export const EFFECTS: Record<Effect, EffectStyle> = {
  pause: { en: 'pause', vi: 'nghỉ', seconds: 0.5, inline: '<short pause>' },
  longPause: { en: 'long pause', vi: 'nghỉ dài', seconds: 1.2, inline: '<long pause>' },
  laugh: { en: 'laugh', vi: 'cười', seconds: 0, inline: '<laugh>' },
  sigh: { en: 'sigh', vi: 'thở dài', seconds: 0, inline: '<sigh>' },
};

type Tag = { mood: Mood } | { effect: Effect };

const tagKey = (name: string) => name.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();

const TAGS = new Map<string, Tag>();
for (const [table, make] of [
  [MOODS, (id: string): Tag => ({ mood: id as Mood })],
  [EFFECTS, (id: string): Tag => ({ effect: id as Effect })],
] as const) {
  for (const [id, names] of Object.entries<Names>(table)) {
    for (const name of [names.en, names.vi, ...(names.also ?? [])]) {
      TAGS.set(tagKey(name), make(id));
    }
  }
}

const BRACKETS = /\[([^[\]\n]{1,20})\]/g;

export const hasTags = (text: string): boolean =>
  [...text.matchAll(BRACKETS)].some((match) => TAGS.has(tagKey(match[1]!)));

/** The words alone. Brackets that are not tags are ordinary text and stay. */
export function stripTags(text: string): string {
  if (!hasTags(text)) return text;
  // Spacing is tidied only where a tag was; the rest stays as typed.
  return text
    .replace(BRACKETS, (whole, name: string) => (TAGS.has(tagKey(name)) ? '\0' : whole))
    .replace(/[ \t]*\0(?:[ \t]*\0)*[ \t]*/g, (run, offset: number, source: string) => {
      const end = offset + run.length;
      const between =
        offset > 0 &&
        end < source.length &&
        source[offset - 1] !== '\n' &&
        !/[\n,.!?;:…]/.test(source[end]!);
      return between ? ' ' : '';
    })
    .trim();
}

export type Part = { mood: Mood; text: string } | { mood: Mood; effect: Effect };

/** A mood tag holds until the next one. */
export function parseTags(text: string): Part[] {
  const parts: Part[] = [];
  let current: Mood = 'neutral';
  let words = '';
  let from = 0;
  const flush = () => {
    if (words.trim()) parts.push({ mood: current, text: words.trim() });
    words = '';
  };
  for (const match of text.matchAll(BRACKETS)) {
    const tag = TAGS.get(tagKey(match[1]!));
    if (!tag) continue;
    words += text.slice(from, match.index);
    from = match.index + match[0].length;
    flush();
    if ('mood' in tag) current = tag.mood;
    else parts.push({ mood: current, effect: tag.effect });
  }
  words += text.slice(from);
  flush();
  return parts;
}

// ---------------------------------------------------------------- Each kind of engine

const xml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (letter) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[letter]!,
  );
const signed = (value: number) => (value < 0 ? `${value}` : `+${value}`);

/** Google Cloud: speed, pitch, volume and pauses. */
export function toSsml(text: string): string {
  const body = parseTags(text).map((part) => {
    if ('effect' in part) {
      const { seconds } = EFFECTS[part.effect];
      return seconds ? `<break time="${seconds * 1000}ms"/>` : '';
    }
    if (part.mood === 'neutral') return xml(part.text);
    const { speed, pitch, volume } = MOODS[part.mood];
    const rate = Math.round(speed * 100);
    const decibels = Math.round(20 * Math.log10(volume));
    return `<prosody rate="${rate}%" pitch="${signed(pitch)}st" volume="${signed(decibels)}dB">${xml(part.text)}</prosody>`;
  });
  return `<speak>${body.filter(Boolean).join(' ')}</speak>`;
}

/** What a paid provider is sent, and so what its price is counted on. */
export function billedText(provider: ProviderId, text: string): string {
  if (!hasTags(text)) return text;
  if (provider === 'google') return toSsml(text);
  if (provider === 'fpt') return stripTags(text);
  return text;
}

export interface DeviceSegment {
  text: string;
  speed: number;
  pitch: number;
  volume: number;
  variation: number;
  pause: number;
  /** Extra silence after the segment. */
  silence: number;
}

const segment = (name: Mood, text: string, speed: number): DeviceSegment => {
  const style = MOODS[name];
  return {
    text,
    speed: speed * style.speed,
    pitch: style.pitch,
    volume: style.volume,
    variation: style.variation,
    pause: style.pause,
    silence: 0,
  };
};

/** On-device voices: the same words with different speed, pitch, volume and pauses. */
export function deviceSegments(text: string, speed: number): DeviceSegment[] {
  if (!hasTags(text)) return [segment('neutral', text, speed)];
  const segments: DeviceSegment[] = [];
  for (const part of parseTags(text)) {
    if ('text' in part) {
      segments.push(segment(part.mood, part.text, speed));
      continue;
    }
    const { seconds } = EFFECTS[part.effect];
    if (!seconds) continue;
    const last = segments.at(-1);
    if (last) last.silence += seconds;
    else segments.push({ ...segment(part.mood, '', speed), silence: seconds });
  }
  return segments;
}

// ---------------------------------------------------------------- Buttons and auto tag

const VIETNAMESE = /[ăđơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
export const isVietnamese = (text: string): boolean => VIETNAMESE.test(text.normalize('NFC'));

export const tagFor = (id: Mood | Effect, vietnamese: boolean): string => {
  const names: Names = id in MOODS ? MOODS[id as Mood] : EFFECTS[id as Effect];
  return `[${vietnamese ? names.vi : names.en}]`;
};

/** Whole words or phrases, in any language that uses spaces. */
const cue = (...phrases: string[]) =>
  new RegExp(`(?<![\\p{L}\\p{M}])(?:${phrases.join('|')})(?![\\p{L}\\p{M}])`, 'u');

// Checked in this order; the first that matches wins.
const CUES: [Mood, RegExp][] = [
  ['whisper', cue('thì thầm', 'bí mật', 'nói nhỏ', 'khe khẽ', 'whisper(?:s|ing)?', 'secretly')],
  [
    'angry',
    cue(
      'tức giận', 'giận', 'bực', 'phẫn nộ', 'ghét', 'không thể chấp nhận', 'quá đáng',
      'angry', 'furious', 'hate', 'unacceptable', 'how dare',
    ),
  ],
  [
    'sad',
    cue(
      'buồn(?! cười| ngủ| nôn)', 'tiếc', 'đau lòng', 'đau đớn', 'khóc', 'chia tay', 'cô đơn',
      'mất mát', 'qua đời', 'thất vọng', 'xin lỗi', 'đáng thương', 'không vui', 'chẳng vui',
      'sad', 'sorry', 'unfortunately', 'crying', 'lonely', 'miss you', 'heartbroken',
      'not happy', 'passed away',
    ),
  ],
  [
    'serious',
    cue(
      'cảnh báo', 'chú ý', 'lưu ý', 'quan trọng', 'nguy hiểm', 'nghiêm cấm', 'tuyệt đối không',
      'warning', 'important', 'danger(?:ous)?', 'attention', 'caution',
    ),
  ],
  [
    'calm',
    cue(
      'bình yên', 'thư giãn', 'hít thở', 'hít vào', 'thở ra', 'nhẹ nhàng', 'ngủ ngon',
      'yên tĩnh', 'relax', 'breathe', 'peaceful', 'calm', 'gently', 'good night',
    ),
  ],
  [
    'excited',
    cue(
      'hào hứng', 'bất ngờ', 'wow', 'khuyến mãi', 'giảm giá', 'nhanh tay', 'cực kỳ', 'bùng nổ',
      'không thể tin', 'ôi trời', 'amazing', 'incredible', 'unbelievable', 'hurry', 'sale',
      "can't wait", 'exciting', 'excited',
    ),
  ],
  [
    'happy',
    cue(
      // "vui lòng" only means "please".
      '(?<!(?:không|chẳng|chả) )vui(?! lòng)', 'hạnh phúc', 'tuyệt vời', 'chúc mừng',
      'yêu thích', 'may mắn', 'thích quá', 'đáng yêu', 'buồn cười',
      '(?<!(?:not|never) )(?:happy|glad)', 'great', 'wonderful', 'love', 'congratulations',
      'awesome', 'fantastic',
    ),
  ],
];

/** A sentence ends at punctuation followed by a space, so "3.5" is not cut. */
const SENTENCE = /[\s\S]*?(?:[.!?…]+["'”’)]*(?=\s|$)|\n|$)\s*/g;

/**
 * Adds tags from simple word and punctuation rules, for Vietnamese and English. It only
 * inserts: the words are never changed. The person can edit what it added.
 */
export function autoTag(input: string): { text: string; added: number } {
  const source = input.normalize('NFC');
  const vietnamese = isVietnamese(source);
  let current: Mood = 'neutral';
  let added = 0;
  const text = source.replace(SENTENCE, (sentence: string, offset: number) => {
    if (!/[\p{L}\p{N}]/u.test(sentence)) return sentence;
    const lower = sentence.toLowerCase();
    const next: Mood =
      CUES.find(([, pattern]) => pattern.test(lower))?.[0] ??
      (/!["'”’)]*\s*$/.test(sentence) ? 'excited' : 'neutral');
    let result = sentence;
    if (next !== current) {
      const lead = /^\s*/.exec(sentence)![0];
      result = `${lead}${tagFor(next, vietnamese)} ${sentence.slice(lead.length)}`;
      current = next;
      added++;
    }
    const trailsOff = /(?:…|\.\.\.)["'”’)]*\s*$/.test(sentence);
    if (trailsOff && offset + sentence.length < source.length) {
      result = `${result.trimEnd()} ${tagFor('pause', vietnamese)}${/\s*$/.exec(sentence)![0]}`;
      added++;
    }
    return result;
  });
  return { text, added };
}
