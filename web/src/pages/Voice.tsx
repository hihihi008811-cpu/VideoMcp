import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '../../../shared/api';
import { priceFor } from '../../../shared/credits';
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
const ACCENTS = { north: 'Northern', central: 'Central', south: 'Southern' };
const GENDERS: Record<string, string> = {
  female: 'Female',
  male: 'Male',
  neutral: 'Neutral',
  unknown: 'Gender not stated',
};

const describe = (voice: Voice) =>
  [
    names.of(voice.language) ?? voice.language,
    voice.accent && ACCENTS[voice.accent],
    voice.gender !== 'unknown' && GENDERS[voice.gender],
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
      audio.src = target.sampleUrl;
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
          <summary>Paid audio still kept ({clips.length})</summary>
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
  const max = onDevice ? DEVICE_MAX_CHARACTERS : props.maxCharacters;
  const characters = countCharacters(text);
  // priceFor refuses a quantity of nothing, and the box starts empty.
  const credits = characters
    ? priceFor({ credits: voice.creditsPer1000, unit: '1000_chars' }, characters)
    : 0;
  const short = !onDevice && wallet !== null && wallet.purchased < credits;

  function generate() {
    setStatus('');
    void making.run(async () => {
      if (onDevice) {
        const audio = await speakOnDevice(voice.device!, cleanText(text), speed, setStatus);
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
      <label className="field">
        <span>Text to speak</span>
        <textarea
          rows={6}
          value={text}
          maxLength={max}
          onChange={(event) => props.onText(event.target.value)}
        />
        <small>
          {count(characters)} of {count(max)} characters
        </small>
      </label>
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
          {wallet && ` You have ${count(wallet.purchased)}.`}{' '}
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
        disabled={making.busy || characters < 3 || characters > max || short}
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

function Slider(props: {
  label: string;
  value: number;
  range: { min: number; max: number; step: number };
  onChange: (value: number) => void;
}) {
  return (
    <label className="field">
      <span>
        {props.label}: {props.value}
      </span>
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
            `${names.of(entry.code) ?? entry.code} (${entry.voices})`,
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
