import { useCallback, useEffect, useRef, useState } from 'react';
import type { Estimate } from '../../../shared/credits';
import { clock, sizeText, type MediaDetail } from '../../../shared/media';
import { api, errorText } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { extractSound, grabFrames, pickedFiles, saveFrames, transcribe } from '../media';
import { Link, navigate } from '../router';
import { count } from '../wallet';

const LANGUAGES: [string, string][] = [
  ['', 'Detect the language'],
  ['vi', 'Vietnamese'],
  ['en', 'English'],
  ['zh', 'Chinese'],
  ['ja', 'Japanese'],
  ['ko', 'Korean'],
  ['th', 'Thai'],
  ['fr', 'French'],
];

export function VideoPage() {
  const [id] = useState(() => new URLSearchParams(location.search).get('id') ?? '');
  const [media, setMedia] = useState<MediaDetail | null>(null);
  const [price, setPrice] = useState<number>();
  const [loadError, setLoadError] = useState('');
  const player = useRef<HTMLVideoElement>(null);

  const reload = useCallback(async () => {
    try {
      const fresh = (await api<{ media: MediaDetail }>(`/media/${encodeURIComponent(id)}`)).media;
      // The link changes on every load; keeping the first one stops the player restarting.
      setMedia((old) => (old ? { ...fresh, videoUrl: old.videoUrl } : fresh));
      setLoadError('');
      const quantity = Math.max(1, Math.ceil(fresh.durationMs / 1000));
      const { estimate } = await api<{ estimate: Estimate }>('/credits/estimate', 'POST', {
        items: [{ operation: 'transcription', quantity }],
      });
      setPrice(estimate.total);
    } catch (failure) {
      setLoadError(errorText(failure));
    }
  }, [id]);
  useEffect(() => {
    void reload();
  }, [reload]);

  if (!media) {
    return (
      <>
        <h1>Video</h1>
        {loadError ? <ErrorText>{loadError}</ErrorText> : <p className="muted">Loading…</p>}
        <Link to="/videos">Back to your videos</Link>
      </>
    );
  }

  /** The chosen file if it is still in memory, otherwise the stored copy. */
  async function source(): Promise<Blob> {
    const kept = pickedFiles.get(id);
    if (kept) return kept;
    const fresh = (await api<{ media: MediaDetail }>(`/media/${encodeURIComponent(id)}`)).media;
    const response = await fetch(fresh.videoUrl).catch(() => null);
    if (!response?.ok) throw new Error('The stored video could not be downloaded. Try again.');
    const blob = await response.blob();
    pickedFiles.set(id, blob);
    return blob;
  }

  const seek = (seconds: number) => {
    if (!player.current) return;
    player.current.currentTime = seconds;
    void player.current.play().catch(() => {});
    player.current.scrollIntoView({ block: 'nearest' });
  };

  return (
    <>
      <h1>{media.filename}</h1>
      <video ref={player} src={media.videoUrl} controls playsInline preload="metadata" />
      <p className="muted small">
        {`${clock(media.durationMs / 1000)}, ${sizeText(media.sizeBytes)}, ${media.width}×${media.height}. Deleted on ${when.format(media.expiresAt * 1000)}.`}
      </p>
      <p>
        <a href={`${media.videoUrl}&download=1`} download={media.filename} className="secondary">
          Download the video
        </a>
      </p>
      <ErrorText>{loadError}</ErrorText>

      <Transcript media={media} price={price} source={source} seek={seek} onDone={reload} />
      <Frames media={media} source={source} seek={seek} onDone={reload} />

      <h2>Ask Claude</h2>
      <p className="muted">
        <Link to="/connect">Connect Claude</Link>, then ask it about this video by its file name.
      </p>
      <Remove id={id} />
    </>
  );
}

interface SectionProps {
  media: MediaDetail;
  source: () => Promise<Blob>;
  seek: (seconds: number) => void;
  onDone: () => Promise<void>;
}

/** One long task with a progress line and a way to stop it. */
function useTask() {
  const action = useAction();
  const [step, setStep] = useState('');
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);
  const start = (work: (signal: AbortSignal) => Promise<void>) => {
    stop.current = new AbortController();
    void action.run(() => work(stop.current!.signal)).then(() => setStep(''));
  };
  return { ...action, step, setStep, start, stop: () => stop.current?.abort() };
}

function Transcript({ media, price, source, seek, onDone }: SectionProps & { price?: number }) {
  const [language, setLanguage] = useState('');
  const [copied, setCopied] = useState(false);
  const task = useTask();

  const text = media.segments.map((line) => `[${clock(line.start)}] ${line.text}`).join('\n');
  const [file, setFile] = useState('');
  useEffect(() => {
    if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    setFile(url);
    return () => URL.revokeObjectURL(url);
  }, [text]);

  function run() {
    task.start(async (signal) => {
      task.setStep('Getting the sound out of the video…');
      const samples = await extractSound(await source());
      task.setStep('Transcribing…');
      await transcribe(
        media.id,
        samples,
        { language: language || null, expectedCredits: price! },
        (done, total) => task.setStep(`Transcribing, part ${done} of ${total}…`),
        signal,
      );
      await onDone();
    });
  }

  return (
    <>
      <h2>Transcript</h2>
      {media.transcript === 'done' ? (
        <>
          <p className="muted small">
            Made by speech recognition, so check names and numbers. Tap a time to jump there.
          </p>
          {media.segments.length === 0 ? (
            <p>No speech was heard in this video.</p>
          ) : (
            <>
              <p className="actions">
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(text).then(() => setCopied(true))}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
                <a href={file} download={`${media.filename}.txt`} className="secondary">
                  Download as text
                </a>
              </p>
              <ul className="rows">
                {media.segments.map((line, index) => (
                  <li key={index} className="line">
                    <button type="button" className="clock" onClick={() => seek(line.start)}>
                      {clock(line.start)}
                    </button>
                    <span>{line.text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ) : (
        <div className="panel">
          <label className="field">
            <span>Spoken language</span>
            <select value={language} onChange={(e) => setLanguage(e.target.value)} disabled={task.busy}>
              {LANGUAGES.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          {task.busy ? (
            <>
              <p>{task.step}</p>
              <p className="muted small">Keep this page open.</p>
              <button type="button" onClick={task.stop}>
                Stop
              </button>
            </>
          ) : (
            <button type="button" className="button" onClick={run} disabled={price === undefined}>
              {price === undefined ? 'Transcribe' : `Transcribe for ${count(price)} Credits`}
            </button>
          )}
          <p className="muted small">
            Credits are taken only when the whole transcript is ready. A stopped or unfinished one
            is refunded within an hour or two.
          </p>
          <ErrorText>{task.error}</ErrorText>
        </div>
      )}
    </>
  );
}

function Frames({ media, source, seek, onDone }: SectionProps) {
  const task = useTask();

  function run() {
    task.start(async (signal) => {
      task.setStep('Opening the video…');
      const frames = await grabFrames(
        await source(),
        media.durationMs,
        (done, total) => task.setStep(`Looking at picture ${done} of ${total}…`),
        signal,
      );
      task.setStep('Saving…');
      await saveFrames(media.id, frames);
      await onDone();
    });
  }

  return (
    <>
      <h2>Key frames</h2>
      {media.frames > 0 ? (
        <ul className="frames">
          {media.keyframes.map((frame) => (
            <li key={frame.atMs}>
              <button type="button" onClick={() => seek(frame.atMs / 1000)}>
                <img src={frame.url} alt={`Picture at ${clock(frame.atMs / 1000)}`} loading="lazy" />
                <span className="clock">{clock(frame.atMs / 1000)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <div className="panel">
          <p className="muted">Pictures where the scene changes, so Claude can see the video.</p>
          {task.busy ? (
            <>
              <p>{task.step}</p>
              <button type="button" onClick={task.stop}>
                Stop
              </button>
            </>
          ) : (
            <button type="button" className="button" onClick={run}>
              Save key frames (free)
            </button>
          )}
          <ErrorText>{task.error}</ErrorText>
        </div>
      )}
    </>
  );
}

function Remove({ id }: { id: string }) {
  const [asking, setAsking] = useState(false);
  const action = useAction();
  const remove = () =>
    void action.run(async () => {
      await api(`/media/${id}`, 'DELETE');
      pickedFiles.delete(id);
      navigate('/videos');
    });
  return (
    <>
      <p className="actions">
        {asking ? (
          <>
            <button type="button" className="danger" onClick={remove} disabled={action.busy}>
              Delete the video and its results
            </button>
            <button type="button" onClick={() => setAsking(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className="danger" onClick={() => setAsking(true)}>
            Delete now
          </button>
        )}
      </p>
      <ErrorText>{action.error}</ErrorText>
    </>
  );
}
