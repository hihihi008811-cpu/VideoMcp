import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { User } from '../../../shared/api';
import { priceFor } from '../../../shared/credits';
import {
  autoTag,
  billedText,
  EMOTION_SUPPORT,
  hasTags,
  isVietnamese,
  MOODS,
  stripTags,
  tagFor,
  type Effect,
  type Mood,
} from '../../../shared/emotions';
import {
  cleanText,
  countCharacters,
  DEVICE_MAX_CHARACTERS,
  type Clip,
  type ClipInfo,
  type Voice,
  type VoiceFacets,
  type VoicePage,
} from '../../../shared/voices';
import { api, errorText, RequestError } from '../api';
import { ErrorText } from '../components';
import { speakOnDevice } from '../engine';
import { when } from '../history';
import { useAction } from '../hooks';
import { Link } from '../router';
import { count, useWallet } from '../wallet';

const names = new Intl.DisplayNames(['en'], { type: 'language' });
/** 'mul' is a voice that speaks many languages. */
const languageName = (code: string) =>
  code === 'mul' ? 'Many languages' : (names.of(code) ?? code);
const ACCENTS = { north: 'Northern', central: 'Central', south: 'Southern' };
const GENDERS: Record<string, string> = {
  female: 'Female',
  male: 'Male',
  neutral: 'Neutral',
  unknown: 'Gender not stated',
};

const describe = (voice: Voice) =>
  [
    languageName(voice.language),
    voice.accent && ACCENTS[voice.accent],
    voice.gender !== 'unknown' && GENDERS[voice.gender],
    EMOTION_SUPPORT[voice.provider] === 'acted' && 'acts emotions',
    voice.engine === 'device' ? 'free, made on your phone' : `${voice.creditsPer1000} Credits per 1,000`,
  ]
    .filter(Boolean)
    .join(', ');

const toBlob = (base64: string, type: string) =>
  new Blob([Uint8Array.from(atob(base64), (letter) => letter.charCodeAt(0))], { type });

interface Result {
  url: string;
  fileName: string;
  note: string;
}

/** An object URL that is freed when replaced or when the page closes. */
function useResult() {
  const [result, setResult] = useState<Result | null>(null);
  useEffect(
    () => () => {
      if (result) URL.revokeObjectURL(result.url);
    },
    [result],
  );
  const show = useCallback((audio: Blob, name: string, note: string) => {
    const extension = audio.type === 'audio/wav' ? 'wav' : 'mp3';
    const safe = name.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40);
    setResult({ url: URL.createObjectURL(audio), fileName: `${safe}.${extension}`, note });
  }, []);
  return { result, show };
}

export function VoiceStudio({ user }: { user: User }) {
  const [voice, setVoice] = useState<Voice | null>(null);
  const [text, setText] = useState('');
  const [facets, setFacets] = useState<VoiceFacets | null>(null);
  const [clips, setClips] = useState<ClipInfo[]>([]);
  const { result, show } = useResult();
  const loading = useAction();
  const player = useRef<HTMLAudioElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const { run } = loading;

  const loadClips = useCallback(async () => {
    setClips((await api<{ clips: ClipInfo[] }>('/voices/clips')).clips);
  }, []);

  const openClip = useCallback(
    async (id: string) => {
      const { clip } = await api<{ clip: Clip }>(`/voices/clips/${encodeURIComponent(id)}`);
      show(toBlob(clip.audio, clip.contentType), clip.voiceName, `${clip.voiceName}, already paid`);
    },
    [show],
  );

  // Claude sends links with ?voice= or ?clip=, and the text after '#'.
  useEffect(() => {
    void run(async () => {
      const query = new URLSearchParams(location.search);
      const given = new URLSearchParams(location.hash.slice(1)).get('text');
      if (given) setText(given.slice(0, DEVICE_MAX_CHARACTERS));
      setFacets((await api<{ facets: VoiceFacets }>('/voices/facets')).facets);
      await loadClips();
      const id = query.get('voice');
      if (id) setVoice((await api<{ voice: Voice }>(`/voices/one?id=${encodeURIComponent(id)}`)).voice);
      const clip = query.get('clip');
      if (clip) await openClip(clip);
    });
  }, [run, loadClips, openClip]);

  function choose(next: Voice) {
    setVoice(next);
    top.current?.scrollIntoView({ behavior: 'smooth' });
  }

  async function preview(target: Voice) {
    const audio = player.current!;
    if (target.sampleUrl) {
      // Passed through this site: some networks cannot reach the sample host.
      audio.src = `/api/voices/file/sample?voice=${encodeURIComponent(target.id)}`;
    } else {
      const sample = await api<{ audio: string; contentType: string }>('/voices/preview', 'POST', {
        voiceId: target.id,
      });
      if (audio.src.startsWith('blob:')) URL.revokeObjectURL(audio.src);
      audio.src = URL.createObjectURL(toBlob(sample.audio, sample.contentType));
    }
    await audio.play().catch(() => {
      throw new Error('This phone did not play the sample. Tap Preview again.');
    });
  }

  return (
    <div ref={top}>
      <h1>Voice</h1>
      <ErrorText>{loading.error}</ErrorText>
      <audio ref={player} />

      {voice ? (
        <Generator
          key={voice.id}
          voice={voice}
          text={text}
          onText={setText}
          maxCharacters={facets?.maxCharacters ?? 2000}
          onResult={show}
          onPaid={loadClips}
          onPreview={() => preview(voice)}
        />
      ) : (
        <p className="muted">Choose a voice from the library below.</p>
      )}

      {result && (
        <div className="panel" role="status">
          <p className="small">{result.note}</p>
          <audio controls src={result.url} />
          <p>
            <a href={result.url} download={result.fileName}>
              Download
            </a>
          </p>
        </div>
      )}

      {clips.length > 0 && (
        <details>
          <summary>{`Paid audio still kept (${clips.length})`}</summary>
          <p className="muted small">Download it soon: it is removed after about an hour.</p>
          <ul className="rows">
            {clips.map((clip) => (
              <li key={clip.id} className="row">
                <span>
                  {clip.voiceName}
                  <span className="muted small block">
                    {count(clip.characters)} characters, {when.format(clip.createdAt * 1000)}
                  </span>
                </span>
                <button type="button" onClick={() => void run(() => openClip(clip.id))}>
                  Open
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      <h2>Voice library</h2>
      {facets && facets.total === 0 && (
        <p>
          The library is empty. The site owner has to sync a voice provider first.
          {user.role === 'admin' && (
            <>
              {' '}
              <Link to="/admin/voices">Set up voices</Link>
            </>
          )}
        </p>
      )}
      {facets && facets.total > 0 && (
        <Library facets={facets} selected={voice?.id} onSelect={choose} onPreview={preview} />
      )}
      {facets?.providers.some((provider) => !provider.configured) && (
        <p className="muted small">
          Needs configuration:{' '}
          {facets.providers
            .filter((provider) => !provider.configured)
            .map((provider) => provider.name)
            .join(', ')}
          .
        </p>
      )}
    </div>
  );
}

function Generator(props: {
  voice: Voice;
  text: string;
  onText: (text: string) => void;
  maxCharacters: number;
  onResult: (audio: Blob, name: string, note: string) => void;
  onPaid: () => Promise<void>;
  onPreview: () => Promise<void>;
}) {
  const { voice, text } = props;
  const [speed, setSpeed] = useState(voice.speed?.default ?? 1);
  const [pitch, setPitch] = useState(voice.pitch?.default ?? 0);
  const [status, setStatus] = useState('');
  const making = useAction();
  const sample = useAction();
  const { wallet, reload } = useWallet();
  // The same request keeps its id until it succeeds or clearly fails, so that a lost
  // connection and a second tap cannot charge twice.
  const pending = useRef<{ signature: string; id: string } | null>(null);

  const onDevice = voice.engine === 'device';
  const max = onDevice
    ? DEVICE_MAX_CHARACTERS
    : Math.min(props.maxCharacters, voice.maxCharacters ?? Infinity);
  const characters = countCharacters(text);
  const spoken = countCharacters(stripTags(cleanText(text)));
  // Emotion tags change what a paid provider is sent, and the price follows it.
  const billed = countCharacters(billedText(voice.provider, cleanText(text)));
  // priceFor refuses a quantity of nothing, and the box starts empty.
  const credits =
    !onDevice && billed
      ? priceFor({ credits: voice.creditsPer1000, unit: '1000_chars' }, billed)
      : 0;
  const short = !onDevice && wallet !== null && wallet.purchased < credits;

  function generate() {
    setStatus('');
    void making.run(async () => {
      if (onDevice) {
        const audio = await speakOnDevice(
          voice.id,
          voice.device!,
          cleanText(text),
          speed,
          setStatus,
        );
        props.onResult(audio, voice.name, `${voice.name}, free`);
        setStatus('');
        api('/voices/used', 'POST', { voiceId: voice.id }).catch(() => {});
        return;
      }
      const signature = JSON.stringify([text, speed, pitch]);
      if (pending.current?.signature !== signature) {
        pending.current = { signature, id: crypto.randomUUID() };
      }
      try {
        const { clip, charged } = await api<{ clip: Clip; charged: number }>(
          '/voices/speech',
          'POST',
          {
            voiceId: voice.id,
            text,
            speed,
            pitch,
            expectedCredits: credits,
            requestId: pending.current.id,
          },
        );
        pending.current = null;
        props.onResult(
          toBlob(clip.audio, clip.contentType),
          voice.name,
          `${voice.name}, ${charged} Credits`,
        );
        await props.onPaid();
      } catch (failure) {
        const unsure =
          failure instanceof RequestError && ['network', 'unknown', 'in_progress'].includes(failure.code);
        if (!unsure) pending.current = null;
        throw new Error(errorText(failure));
      } finally {
        void reload();
      }
    });
  }

  return (
    <div className="panel">
      <h3>{voice.name}</h3>
      <p className="muted small">{describe(voice)}</p>
      <p className="actions">
        <button type="button" disabled={sample.busy} onClick={() => void sample.run(props.onPreview)}>
          {sample.busy ? 'Loading…' : 'Preview'}
        </button>
      </p>
      <ErrorText>{sample.error}</ErrorText>
      <TextWithTags voice={voice} text={text} max={max} onText={props.onText} />
      {/* One string: page translation loses updates to a line made of several pieces. */}
      <p className="muted small">
        {`${count(characters)} of ${count(max)} characters${
          !onDevice && billed !== characters ? `. The price counts ${count(billed)}.` : ''
        }`}
      </p>
      {voice.speed && (
        <Slider label="Speed" value={speed} range={voice.speed} onChange={setSpeed} />
      )}
      {voice.pitch && (
        <Slider label="Pitch" value={pitch} range={voice.pitch} onChange={setPitch} />
      )}
      {onDevice ? (
        <p className="muted small">
          The first use downloads about {Math.round((voice.device?.sizeBytes ?? 0) / 1e6)} MB. Use
          Wi-Fi. Licence: {voice.license.name}.{' '}
          <a href={voice.license.url} target="_blank" rel="noreferrer">
            Model card
          </a>
          . {voice.license.note}
        </p>
      ) : (
        <p className="muted small">
          Paid with Purchased Credits only.
          <span>{wallet ? ` You have ${count(wallet.purchased)}. ` : ' '}</span>
          {short && <Link to="/topup">Top up</Link>}
        </p>
      )}
      <ErrorText>{making.error}</ErrorText>
      <p role="status" className="notice">
        {status}
      </p>
      <button
        type="button"
        className="button"
        disabled={making.busy || spoken < 3 || characters > max || short}
        onClick={generate}
      >
        {making.busy
          ? 'Working…'
          : onDevice
            ? 'Generate on this phone (free)'
            : `Generate for ${count(credits)} Credits`}
      </button>
    </div>
  );
}

const MOOD_BUTTONS = Object.keys(MOODS) as Mood[];
const LABELS: Record<Mood | Effect, string> = {
  happy: 'Happy',
  excited: 'Excited',
  sad: 'Sad',
  angry: 'Angry',
  calm: 'Calm',
  serious: 'Serious',
  whisper: 'Whisper',
  neutral: 'Neutral',
  pause: 'Pause',
  longPause: 'Long pause',
  laugh: 'Laugh',
  sigh: 'Sigh',
};

/** The text box with its emotion tag buttons and auto tag. */
function TextWithTags(props: {
  voice: Voice;
  text: string;
  max: number;
  onText: (text: string) => void;
}) {
  const { voice, text, max, onText } = props;
  const area = useRef<HTMLTextAreaElement>(null);
  // Where the cursor goes once an inserted tag is on screen.
  const cursor = useRef<number | null>(null);
  const [notice, setNotice] = useState('');
  useLayoutEffect(() => {
    // Not focused, so a phone keyboard stays closed.
    if (cursor.current !== null) area.current?.setSelectionRange(cursor.current, cursor.current);
    cursor.current = null;
  }, [text]);
  const support = EMOTION_SUPPORT[voice.provider];
  // Tags are written in the language of the text. Both are understood.
  const vietnamese = text.trim()
    ? isVietnamese(text)
    : voice.language.startsWith('vi') || voice.language === 'mul';
  const effects: Effect[] =
    support === 'acted' ? ['pause', 'longPause', 'laugh', 'sigh'] : ['pause', 'longPause'];

  function insert(id: Mood | Effect) {
    const box = area.current!;
    const from = box.selectionStart;
    const before = text.slice(0, from);
    const after = text.slice(box.selectionEnd);
    const tag = `${before && !/\s$/.test(before) ? ' ' : ''}${tagFor(id, vietnamese)}${/^\s/.test(after) ? '' : ' '}`;
    const next = before + tag + after;
    if (next.length > max) return setNotice('No room for another tag.');
    setNotice('');
    // The next tag, or typing, goes after this one.
    cursor.current = from + tag.length;
    onText(next);
  }

  function auto() {
    if (hasTags(text)) return setNotice('The text already has tags. Tap Remove tags first.');
    const result = autoTag(text);
    if (!result.added) return setNotice('No feeling found in the words. Add tags with the buttons.');
    if (result.text.length > max) return setNotice('The tags do not fit. Shorten the text.');
    setNotice(`Added ${result.added} tags. Check them and change any that are wrong.`);
    onText(result.text);
  }

  return (
    <>
      <label className="field">
        <span>Text to speak</span>
        <textarea
          ref={area}
          rows={6}
          value={text}
          maxLength={max}
          onChange={(event) => {
            setNotice('');
            onText(event.target.value);
          }}
        />
      </label>
      {support === 'none' ? (
        hasTags(text) && (
          <p className="muted small">This voice cannot do emotions. Tags are removed.</p>
        )
      ) : (
        <>
          <p className="actions tags" role="group" aria-label="Emotion tags">
            {[...MOOD_BUTTONS, ...effects].map((id) => (
              <button key={id} type="button" onClick={() => insert(id)}>
                {LABELS[id]}
              </button>
            ))}
          </p>
          <p className="actions">
            <button type="button" disabled={!text.trim()} onClick={auto}>
              Auto tag
            </button>
            <button
              type="button"
              disabled={!hasTags(text)}
              onClick={() => {
                setNotice('');
                onText(stripTags(text));
              }}
            >
              Remove tags
            </button>
          </p>
          <p className="muted small">
            A feeling lasts until the next tag.{' '}
            {support === 'acted'
              ? 'This voice acts it. On the free tier Google may use your text to improve its products.'
              : voice.provider === 'piper'
                ? 'This voice cannot act: it only changes speed, pitch, volume and pauses.'
                : 'This voice only changes speed, pitch, volume and pauses. Tags add to the price.'}
          </p>
        </>
      )}
      <p role="status" className="notice">
        {notice}
      </p>
    </>
  );
}

function Slider(props: {
  label: string;
  value: number;
  range: { min: number; max: number; step: number };
  onChange: (value: number) => void;
}) {
  return (
    <label className="field">
      <span>{`${props.label}: ${props.value}`}</span>
      <input
        type="range"
        min={props.range.min}
        max={props.range.max}
        step={props.range.step}
        value={props.value}
        onChange={(event) => props.onChange(Number(event.target.value))}
      />
    </label>
  );
}

function Library(props: {
  facets: VoiceFacets;
  selected: string | undefined;
  onSelect: (voice: Voice) => void;
  onPreview: (voice: Voice) => Promise<void>;
}) {
  const { facets } = props;
  const [filters, setFilters] = useState({
    q: '',
    language: facets.languages.some((entry) => entry.code === 'vi-VN') ? 'vi-VN' : '',
    gender: '',
    accent: '',
    provider: '',
    list: 'all',
  });
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const many = facets.languages.find((entry) => entry.code === 'mul')?.voices ?? 0;
  const row = useAction();

  const load = useCallback(
    async (cursor: string | null) => {
      const query = new URLSearchParams(
        Object.entries(filters).filter(([, value]) => value !== ''),
      );
      if (cursor) query.set('cursor', cursor);
      // A slower answer to an older search must not replace a newer one.
      const ticket = ++latest.current;
      try {
        const page = await api<VoicePage>(`/voices?${query}`);
        if (ticket !== latest.current) return;
        setVoices((shown) => (cursor ? [...(shown ?? []), ...page.voices] : page.voices));
        setNext(page.next);
        setError('');
      } catch (failure) {
        if (ticket === latest.current) setError(errorText(failure));
      }
    },
    [filters],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(null), 300);
    return () => clearTimeout(timer);
  }, [load]);

  const set = (name: keyof typeof filters, value: string) =>
    setFilters((current) => ({ ...current, [name]: value }));

  const select = (
    name: 'language' | 'gender' | 'accent' | 'provider',
    all: string,
    options: [string, string][],
  ) => (
    <select aria-label={all} value={filters[name]} onChange={(event) => set(name, event.target.value)}>
      <option value="">{all}</option>
      {options.map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );

  function favorite(voice: Voice) {
    void row.run(async () => {
      await api('/voices/favorite', 'PUT', { voiceId: voice.id, favorite: !voice.favorite });
      setVoices(
        (shown) =>
          shown?.map((item) =>
            item.id === voice.id ? { ...item, favorite: !voice.favorite } : item,
          ) ?? null,
      );
    });
  }

  return (
    <>
      <p className="muted small">{count(facets.total)} voices</p>
      <p className="actions" role="group" aria-label="Which voices">
        {['all', 'favorites', 'recent'].map((list) => (
          <button
            key={list}
            type="button"
            aria-pressed={filters.list === list}
            onClick={() => set('list', list)}
          >
            {list === 'all' ? 'All' : list === 'favorites' ? 'Favorites' : 'Recent'}
          </button>
        ))}
      </p>
      <div className="filters">
        <input
          type="search"
          aria-label="Search voices"
          placeholder="Search name or language"
          value={filters.q}
          maxLength={100}
          onChange={(event) => set('q', event.target.value)}
        />
        {select(
          'language',
          'All languages',
          facets.languages.map((entry) => [
            entry.code,
            // Voices that speak many languages are listed under each one too.
            `${languageName(entry.code)} (${entry.voices + (entry.code === 'mul' ? 0 : many)})`,
          ]),
        )}
        {select(
          'gender',
          'Any gender',
          facets.genders.map((gender) => [gender, GENDERS[gender] ?? gender]),
        )}
        {facets.accents.length > 0 &&
          select(
            'accent',
            'Any accent',
            facets.accents.map((accent) => [accent, ACCENTS[accent as keyof typeof ACCENTS]]),
          )}
        {select(
          'provider',
          'All providers',
          facets.providers
            .filter((provider) => provider.voices > 0)
            .map((provider) => [provider.id, provider.name]),
        )}
      </div>
      <ErrorText>{error || row.error}</ErrorText>
      {voices === null && !error && <p className="muted">Loading…</p>}
      {voices?.length === 0 && <p className="muted">No voices match.</p>}
      <ul className="rows">
        {voices?.map((voice) => (
          <li key={voice.id} className="row wrap">
            <span>
              {voice.name}
              <span className="muted small block">{describe(voice)}</span>
            </span>
            <span className="actions">
              <button
                type="button"
                aria-label={`${voice.favorite ? 'Remove from' : 'Add to'} favorites: ${voice.name}`}
                aria-pressed={voice.favorite}
                onClick={() => favorite(voice)}
              >
                {voice.favorite ? '★' : '☆'}
              </button>
              <button
                type="button"
                aria-label={`Preview ${voice.name}`}
                onClick={() => void row.run(() => props.onPreview(voice))}
              >
                Preview
              </button>
              <button
                type="button"
                aria-label={`Use ${voice.name}`}
                aria-pressed={props.selected === voice.id}
                onClick={() => props.onSelect(voice)}
              >
                Use
              </button>
            </span>
          </li>
        ))}
      </ul>
      {next && (
        <p>
          <button type="button" onClick={() => void load(next)}>
            Show more
          </button>
        </p>
      )}
    </>
  );
}
