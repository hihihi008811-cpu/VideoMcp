// One adapter per voice provider: what voices it has, and how to make speech with it.
// A provider without its key reports "not configured" and is never called.
import { EFFECTS, hasTags, MOODS, parseTags, stripTags, toSsml, type Mood } from '../../../../shared/emotions';
import { base64 } from '../../../../shared/encoding';
import type { ProviderId, Range } from '../../../../shared/voices';
import type { Env } from '../../env';
import { ApiError } from '../http';

export interface ModelRecord {
  key: string;
  name: string;
  rateOperation: 'tts_device' | 'tts_premium' | 'tts_hd';
  commercialUse: 'allowed' | 'restricted' | 'unreviewed';
  /** Whether a newly found model is visible without the admin turning it on. */
  enabledByDefault: boolean;
  licenseName: string;
  licenseUrl: string;
  licenseNote: string;
  engine: Engine;
}

export interface Engine {
  speed?: Range;
  pitch?: Range;
  modelUrl?: string;
  configUrl?: string;
  sampleBase?: string;
  sizeBytes?: number;
  /** A lower limit than the site's, for voices with large audio. */
  maxCharacters?: number;
}

export interface VoiceRecord {
  modelKey: string;
  externalId: string;
  name: string;
  language: string;
  accent: 'north' | 'central' | 'south' | null;
  gender: 'female' | 'male' | 'neutral' | 'unknown';
}

export interface Catalog {
  models: ModelRecord[];
  voices: VoiceRecord[];
}

export interface SpeechRequest {
  voice: string;
  language: string;
  text: string;
  speed: number;
  pitch: number;
}

export interface Audio {
  contentType: string;
  base64: string;
}

export interface Provider {
  id: ProviderId;
  name: string;
  configured(env: Env): boolean;
  listVoices(env: Env): Promise<Catalog>;
  /** Absent for voices that are made in the browser. */
  synthesize?(env: Env, request: SpeechRequest): Promise<Audio>;
}

const TIMEOUT = 25_000;

async function getJson(response: Response, provider: string): Promise<any> {
  if (!response.ok) {
    // The body may explain a wrong key or a disabled API. It never holds our key.
    const detail = (await response.text().catch(() => '')).slice(0, 300);
    console.error(`${provider} answered ${response.status}: ${detail}`);
    throw new ApiError(502, 'provider_failed', `${provider} refused the request (${response.status}).`);
  }
  return response.json();
}

// ---------------------------------------------------------------- Piper (on device)

export const PIPER = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0';
const CC_BY = 'CC BY 4.0';
// Most Piper voices continue the training of the "lessac" voice, whose recordings
// (Blizzard 2013) are licensed for research only.
const LESSAC_NOTE =
  'Dataset is CC BY 4.0 (credit required). The model was trained on top of the Lessac ' +
  'voice, whose recordings are licensed for research only. Decide whether you accept that.';

/** Checked model cards. Everything else must be read before it is switched on. */
const PIPER_CHECKED: Record<string, string> = {
  'en_US-libritts_r-medium': 'LibriTTS-R',
  'en_GB-vctk-medium': 'VCTK',
  'vi_VN-vais1000-medium': 'VAIS-1000',
};
const PIPER_EXCLUDED = [
  'vi_VN-vivos-x_low', // CC BY-NC-SA: not for commercial use.
  'en_US-libritts-high', // The same speakers as libritts_r.
  'ne_NP-google-x_low', // The same speakers as the medium model.
];
const PIPER_SPEED: Range = { min: 0.5, max: 2, step: 0.1, default: 1 };

const title = (name: string) =>
  name.replace(/_/g, ' ').replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());

export function piperCatalog(index: Record<string, any>): Catalog {
  const models: ModelRecord[] = [];
  const voices: VoiceRecord[] = [];
  for (const [key, entry] of Object.entries(index)) {
    // "lessac" itself is the research-only recording.
    if (PIPER_EXCLUDED.includes(key) || entry?.name === 'lessac') continue;
    const files = Object.entries<{ size_bytes?: number }>(entry?.files ?? {});
    const model = files.find(([path]) => path.endsWith('.onnx'));
    const language = String(entry?.language?.code ?? '').replace('_', '-');
    if (!model || !language || !/^[\w./-]+$/.test(model[0])) continue;
    const folder = model[0].slice(0, model[0].lastIndexOf('/'));
    const checked = PIPER_CHECKED[key];
    models.push({
      key,
      // Unique per provider in the database: the same name recurs across languages.
      name: `${entry.name} (${language}, ${entry.quality})`,
      rateOperation: 'tts_device',
      commercialUse: checked ? 'restricted' : 'unreviewed',
      enabledByDefault: false,
      licenseName: checked ? CC_BY : 'See model card',
      licenseUrl: `https://huggingface.co/rhasspy/piper-voices/blob/v1.0.0/${folder}/MODEL_CARD`,
      licenseNote: checked
        ? `${checked}. ${LESSAC_NOTE}`
        : 'Not checked yet. Open the model card and read the licence before switching it on.',
      engine: {
        speed: PIPER_SPEED,
        modelUrl: `${PIPER}/${model[0]}`,
        configUrl: `${PIPER}/${model[0]}.json`,
        sampleBase: `${PIPER}/${folder}/samples/speaker_`,
        sizeBytes: model[1].size_bytes ?? 0,
      },
    });

    const speakers = Object.entries<number>(entry.speaker_id_map ?? {});
    // The emotional model is one person in eight moods, so it counts as one voice.
    const picked =
      key === 'de_DE-thorsten_emotional-medium'
        ? speakers.filter(([label]) => label === 'neutral')
        : speakers;
    const base = { modelKey: key, language, accent: null, gender: 'unknown' as const };
    if (picked.length === 0) {
      voices.push({ ...base, externalId: '0', name: title(entry.name) });
    }
    for (const [label, number] of picked) {
      voices.push({
        ...base,
        externalId: String(number),
        name: `${title(entry.name)} ${label}`,
      });
    }
  }
  return { models, voices };
}

const piper: Provider = {
  id: 'piper',
  name: 'Piper (runs on your device)',
  configured: () => true,
  async listVoices() {
    const response = await fetch(`${PIPER}/voices.json`, {
      signal: AbortSignal.timeout(TIMEOUT),
    });
    return piperCatalog(await getJson(response, 'Hugging Face'));
  },
};

// ---------------------------------------------------------------- Google Cloud

const GOOGLE = 'https://texttospeech.googleapis.com/v1';

/**
 * Only voice types with a known price are listed. Studio (USD 160 per million
 * characters) and custom voices cost more than any price here, so they are left out.
 */
const GOOGLE_TYPES: Record<string, { operation: 'tts_premium' | 'tts_hd'; pitch: boolean }> = {
  Standard: { operation: 'tts_premium', pitch: true }, // USD 4
  Wavenet: { operation: 'tts_premium', pitch: true }, // USD 4
  Neural2: { operation: 'tts_hd', pitch: true }, // USD 16
  Polyglot: { operation: 'tts_hd', pitch: true }, // USD 16
  'Chirp3-HD': { operation: 'tts_hd', pitch: false }, // USD 30
};
const GOOGLE_NAME = /^[a-z]{2,3}-[A-Z]{2}-(Standard|Wavenet|Neural2|Polyglot|Chirp3-HD)-(\w+)$/;

export function googleCatalog(body: any): Catalog {
  const voices: VoiceRecord[] = [];
  const used = new Set<string>();
  for (const voice of body?.voices ?? []) {
    const match = GOOGLE_NAME.exec(String(voice?.name ?? ''));
    const language = voice?.languageCodes?.[0];
    if (!match || typeof language !== 'string') continue;
    const [name, type, label] = match as unknown as [string, string, string];
    used.add(type);
    const gender = voice.ssmlGender;
    voices.push({
      modelKey: type,
      externalId: name,
      name: `${label} (${type})`,
      language,
      accent: null,
      gender: gender === 'FEMALE' ? 'female' : gender === 'MALE' ? 'male' : 'neutral',
    });
  }
  const models = [...used].map((type): ModelRecord => {
    const { operation, pitch } = GOOGLE_TYPES[type]!;
    return {
      key: type,
      name: type,
      rateOperation: operation,
      commercialUse: 'allowed',
      enabledByDefault: true,
      licenseName: 'Google Cloud terms',
      licenseUrl: 'https://cloud.google.com/terms/service-terms',
      licenseNote: 'Paid API under your own Google Cloud account.',
      engine: {
        speed: { min: 0.5, max: 2, step: 0.1, default: 1 },
        ...(pitch ? { pitch: { min: -10, max: 10, step: 1, default: 0 } } : {}),
      },
    };
  });
  return { models, voices };
}

const google: Provider = {
  id: 'google',
  name: 'Google Cloud',
  configured: (env) => Boolean(env.GOOGLE_TTS_API_KEY),
  async listVoices(env) {
    const response = await fetch(`${GOOGLE}/voices`, {
      headers: { 'x-goog-api-key': env.GOOGLE_TTS_API_KEY! },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    return googleCatalog(await getJson(response, 'Google'));
  },
  async synthesize(env, request) {
    const response = await fetch(`${GOOGLE}/text:synthesize`, {
      method: 'POST',
      headers: { 'x-goog-api-key': env.GOOGLE_TTS_API_KEY!, 'content-type': 'application/json' },
      body: JSON.stringify({
        input: hasTags(request.text) ? { ssml: toSsml(request.text) } : { text: request.text },
        voice: { languageCode: request.language, name: request.voice },
        audioConfig: {
          audioEncoding: 'MP3',
          speakingRate: request.speed,
          ...(request.pitch ? { pitch: request.pitch } : {}),
        },
      }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    const body = await getJson(response, 'Google');
    if (typeof body?.audioContent !== 'string' || !body.audioContent) {
      throw new ApiError(502, 'provider_failed', 'Google sent no audio.');
    }
    // Already base64: passed on without decoding, which saves CPU time.
    return { contentType: 'audio/mpeg', base64: body.audioContent };
  },
};

// ---------------------------------------------------------------- FPT.AI

const FPT = 'https://api.fpt.ai/hmi/tts/v5';
/** FPT has no list endpoint. These are the voices in its API documentation. */
const FPT_VOICES: [string, string, 'female' | 'male', 'north' | 'central' | 'south'][] = [
  ['banmai', 'Ban Mai', 'female', 'north'],
  ['thuminh', 'Thu Minh', 'female', 'north'],
  ['leminh', 'Lê Minh', 'male', 'north'],
  ['myan', 'Mỹ An', 'female', 'central'],
  ['giahuy', 'Gia Huy', 'male', 'central'],
  ['lannhi', 'Lan Nhi', 'female', 'south'],
  ['linhsan', 'Linh San', 'female', 'south'],
];
/** Hosts the finished file may be fetched from. Anything else is refused. */
const FPT_HOSTS = /(^|\.)fpt\.(ai|vn)$/;
const FPT_WAITS = [1, 1, 2, 2, 3, 3, 4, 5, 5, 6, 6];

export const fptCatalog = (): Catalog => ({
  models: [
    {
      key: 'v5',
      name: 'FPT.AI v5',
      rateOperation: 'tts_hd', // About USD 13 per million on the smallest paid pack.
      commercialUse: 'unreviewed',
      enabledByDefault: false,
      licenseName: 'FPT.AI terms',
      licenseUrl: 'https://docs.fpt.ai/docs/en/speech/documentation/tts-pricing/',
      licenseNote:
        'The price page does not say whether the audio may be used commercially. Ask FPT before switching it on.',
      engine: { speed: { min: -3, max: 3, step: 1, default: 0 } },
    },
  ],
  voices: FPT_VOICES.map(([externalId, name, gender, accent]) => ({
    modelKey: 'v5',
    externalId,
    name,
    language: 'vi-VN',
    accent,
    gender,
  })),
});

const sleep = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

export function makeFpt(wait: (seconds: number) => Promise<unknown> = sleep): Provider {
  return {
    id: 'fpt',
    name: 'FPT.AI',
    configured: (env) => Boolean(env.FPT_TTS_API_KEY),
    listVoices: async () => fptCatalog(),
    async synthesize(env, request) {
      const response = await fetch(FPT, {
        method: 'POST',
        headers: {
          api_key: env.FPT_TTS_API_KEY!,
          voice: request.voice,
          speed: String(request.speed),
          format: 'mp3',
        },
        body: stripTags(request.text),
        signal: AbortSignal.timeout(TIMEOUT),
      });
      const body = await getJson(response, 'FPT.AI');
      let url: URL;
      try {
        url = new URL(body?.async);
      } catch {
        console.error(`FPT.AI error ${body?.error}: ${String(body?.message).slice(0, 200)}`);
        throw new ApiError(502, 'provider_failed', 'FPT.AI did not accept the text.');
      }
      if (body.error !== 0 || url.protocol !== 'https:' || !FPT_HOSTS.test(url.hostname)) {
        console.error(`FPT.AI returned an unexpected result (host ${url.hostname})`);
        throw new ApiError(502, 'provider_failed', 'FPT.AI sent an unexpected answer.');
      }
      // The file appears a little after the answer.
      for (const seconds of FPT_WAITS) {
        await wait(seconds);
        // Never followed, so the host check above holds. Workers at this compatibility date
        // throw on 'error'; a redirect answer is simply not ok.
        const file = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT) });
        if (!file.ok) continue;
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length === 0) continue;
        if (bytes.length > 1_400_000) {
          throw new ApiError(502, 'provider_failed', 'The audio is too large. Use a shorter text.');
        }
        return { contentType: 'audio/mpeg', base64: base64(bytes) };
      }
      throw new ApiError(502, 'provider_failed', 'FPT.AI did not finish the audio in time.');
    },
  };
}

// ---------------------------------------------------------------- Gemini

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
/** USD 12 per million output tokens from 2027: within the HD price. */
const GEMINI_MODEL = 'gemini-3.8-flash-lite-tts';
/** As base64 this still fits in one database row. */
const GEMINI_MAX_BASE64 = 1_870_000;
const GEMINI_TIMEOUT = 45_000;
const GEMINI_FEMALE = [
  'Achernar', 'Aoede', 'Autonoe', 'Callirrhoe', 'Despina', 'Erinome', 'Gacrux', 'Kore',
  'Laomedeia', 'Leda', 'Pulcherrima', 'Sulafat', 'Vindemiatrix', 'Zephyr',
];
const GEMINI_MALE = [
  'Achird', 'Algenib', 'Algieba', 'Alnilam', 'Charon', 'Enceladus', 'Fenrir', 'Iapetus', 'Orus',
  'Puck', 'Rasalgethi', 'Sadachbia', 'Sadaltager', 'Schedar', 'Umbriel', 'Zubenelgenubi',
];

/** Gemini has a list of voices in its documentation, not in its API. */
export const geminiCatalog = (): Catalog => ({
  models: [
    {
      key: 'flash-lite',
      name: 'Gemini 3.8 Flash-Lite TTS',
      rateOperation: 'tts_hd',
      commercialUse: 'allowed',
      enabledByDefault: true,
      licenseName: 'Gemini API terms',
      licenseUrl: 'https://ai.google.dev/gemini-api/terms',
      licenseNote:
        'Your own AI Studio key. On the free tier Google may use the text and audio to improve its products, and limits requests per day.',
      // 400 characters keep the audio small enough to hand over and to store.
      engine: { speed: { min: 0.7, max: 1.3, step: 0.1, default: 1 }, maxCharacters: 400 },
    },
  ],
  voices: [...GEMINI_FEMALE, ...GEMINI_MALE].map((name) => ({
    modelKey: 'flash-lite',
    externalId: name,
    name,
    // One voice speaks many languages, so it is listed once.
    language: 'mul',
    accent: null,
    gender: GEMINI_FEMALE.includes(name) ? ('female' as const) : ('male' as const),
  })),
});

/** The text as Gemini takes it: one piece per mood, each with its direction. */
export function geminiContent(text: string, speed: number) {
  const pace =
    speed <= 0.8
      ? 'very slow pace'
      : speed < 1
        ? 'slow pace'
        : speed >= 1.2
          ? 'very fast pace'
          : speed > 1
            ? 'fast pace'
            : '';
  const turns: { mood: Mood; text: string }[] = [];
  let sounds = '';
  for (const part of parseTags(text)) {
    const last = turns.at(-1);
    if ('effect' in part) {
      const sound = EFFECTS[part.effect].inline;
      if (last?.mood === part.mood) last.text += ` ${sound}`;
      else sounds += `${sound} `;
    } else if (last?.mood === part.mood) {
      last.text += ` ${sounds}${part.text}`;
      sounds = '';
    } else {
      turns.push({ mood: part.mood, text: sounds + part.text });
      sounds = '';
    }
  }
  if (sounds && turns.length) turns.at(-1)!.text += ` ${sounds.trim()}`;
  return turns.map(({ mood, text: words }) => {
    const style = [MOODS[mood].style, pace].filter(Boolean).join(', ');
    return {
      type: 'text',
      text: words,
      ...(style ? { annotations: [{ type: 'speech_metadata', style }] } : {}),
    };
  });
}

async function geminiJson(response: Response): Promise<any> {
  if (response.ok) return response.json();
  const body: any = await response.json().catch(() => null);
  // Google's own explanation. It never holds our key.
  const reason = String(body?.error?.message ?? '').slice(0, 160);
  console.error(`Gemini answered ${response.status}: ${reason}`);
  throw new ApiError(
    502,
    'provider_failed',
    response.status === 429
      ? "Gemini's limit for now is used up. Try again later."
      : `Gemini refused the request (${response.status}). ${reason}`.trim(),
  );
}

const gemini: Provider = {
  id: 'gemini',
  name: 'Gemini',
  configured: (env) => Boolean(env.GEMINI_API_KEY),
  async listVoices(env) {
    // Makes no audio: it only proves that the key works and the model exists.
    const response = await fetch(`${GEMINI}/models/${GEMINI_MODEL}`, {
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY! },
      signal: AbortSignal.timeout(TIMEOUT),
    });
    await geminiJson(response);
    return geminiCatalog();
  },
  async synthesize(env, request) {
    const response = await fetch(`${GEMINI}/interactions`, {
      method: 'POST',
      headers: { 'x-goog-api-key': env.GEMINI_API_KEY!, 'content-type': 'application/json' },
      body: JSON.stringify({
        model: GEMINI_MODEL,
        input: [{ type: 'user_input', content: geminiContent(request.text, request.speed) }],
        response_format: { type: 'audio', mime_type: 'audio/wav', sample_rate: 16000 },
        generation_config: { speech_config: [{ voice: request.voice }] },
      }),
      signal: AbortSignal.timeout(GEMINI_TIMEOUT),
    });
    const body = await geminiJson(response);
    const audio = (body?.steps ?? [])
      .filter((step: any) => step?.type === 'model_output')
      .flatMap((step: any) => step.content ?? [])
      .filter((part: any) => part?.type === 'audio' && typeof part.data === 'string' && part.data)
      .at(-1);
    if (!audio) throw new ApiError(502, 'provider_failed', 'Gemini sent no audio.');
    if (audio.data.length > GEMINI_MAX_BASE64) {
      throw new ApiError(502, 'provider_failed', 'The audio is too large. Use a shorter text.');
    }
    return { contentType: 'audio/wav', base64: audio.data };
  },
};

export const PROVIDERS: Record<ProviderId, Provider> = { piper, google, fpt: makeFpt(), gemini };

export const configuredProviders = (env: Env): ProviderId[] =>
  Object.values(PROVIDERS)
    .filter((provider) => provider.configured(env))
    .map((provider) => provider.id);
