// Stand-ins for the voice providers, shared by the voice and Claude tests. The shapes follow
// each provider's documented responses; no test talks to a real provider.

const piperVoice = (key: string, speakers: Record<string, number> = {}) => {
  const [code, name, quality] = key.split('-') as [string, string, string];
  const path = `${code.split('_')[0]}/${code}/${name}/${quality}/${key}`;
  return {
    key,
    name,
    quality,
    language: { code },
    speaker_id_map: speakers,
    files: { [`${path}.onnx`]: { size_bytes: 60_000_000 }, [`${path}.onnx.json`]: {} },
  };
};

export const PIPER_INDEX = Object.fromEntries(
  [
    piperVoice('vi_VN-vais1000-medium'),
    piperVoice('vi_VN-vivos-x_low'),
    piperVoice('en_US-lessac-medium'),
    piperVoice(
      'en_US-libritts_r-medium',
      Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${100 + i}`, i])),
    ),
    piperVoice('de_DE-thorsten_emotional-medium', { amused: 0, neutral: 4, sleepy: 6 }),
    // The real list repeats a name and quality across languages.
    piperVoice('da_DK-talesyntese-medium'),
    piperVoice('no_NO-talesyntese-medium'),
  ].map((voice) => [voice.key, voice]),
);

export const googleVoices = () =>
  [
    ['vi-VN-Standard-A', 'FEMALE'],
    ['vi-VN-Wavenet-B', 'MALE'],
    ['vi-VN-Chirp3-HD-Achernar', 'FEMALE'],
    ['en-US-Standard-C', 'FEMALE'],
    ['de-DE-Neural2-A', 'MALE'],
    ['en-US-Studio-O', 'FEMALE'],
  ].map(([name, ssmlGender]) => ({
    name,
    ssmlGender,
    languageCodes: [name!.slice(0, 5)],
  }));

export interface FakeProviders {
  /** Speech requests that reached a provider. */
  spoken: any[];
  google: ReturnType<typeof googleVoices>;
  /** Set to make the next speech request fail. */
  failing: boolean;
  /** Voice files asked from Hugging Face. */
  files: { url: string; range: string | null }[];
  /** Set to a status to refuse voice files. */
  fileStatus: number;
  restore(): void;
}

export function fakeProviders(): FakeProviders {
  const original = globalThis.fetch;
  const state: FakeProviders = {
    spoken: [],
    google: googleVoices(),
    failing: false,
    files: [],
    fileStatus: 200,
    restore: () => void (globalThis.fetch = original),
  };
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('voices.json')) return Response.json(PIPER_INDEX);
    if (url.startsWith('https://huggingface.co/')) {
      const range = new Headers(init?.headers).get('range');
      state.files.push({ url, range });
      if (state.fileStatus !== 200) return new Response('no', { status: state.fileStatus });
      if (range) {
        return new Response('da', { status: 206, headers: { 'content-range': 'bytes 0-1/4' } });
      }
      return new Response('data');
    }
    const gemini = 'https://generativelanguage.googleapis.com/v1beta';
    if (url === `${gemini}/models/gemini-3.8-flash-lite-tts`) {
      return Response.json({ name: 'models/gemini-3.8-flash-lite-tts' });
    }
    if (url === `${gemini}/interactions`) {
      state.spoken.push(JSON.parse(String(init?.body)));
      if (state.failing) {
        return Response.json({ error: { message: 'quota exceeded' } }, { status: 429 });
      }
      const content = [{ type: 'audio', mime_type: 'audio/wav', data: 'UklGRg==' }];
      return Response.json({ steps: [{ type: 'model_output', content }] });
    }
    if (url === 'https://texttospeech.googleapis.com/v1/voices') {
      return Response.json({ voices: state.google });
    }
    if (url === 'https://texttospeech.googleapis.com/v1/text:synthesize') {
      state.spoken.push(JSON.parse(String(init?.body)));
      if (state.failing) return new Response('quota', { status: 429 });
      return Response.json({ audioContent: 'SUQzBAAAAAAA' });
    }
    throw new Error(`unexpected request to ${url}`);
  }) as typeof fetch;
  return state;
}
