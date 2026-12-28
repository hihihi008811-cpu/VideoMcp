import { useCallback, useEffect, useRef, useState } from 'react';
import type { User } from '../../../shared/api';
import {
  clock,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  sizeText,
  videoType,
  type MediaInfo,
  type MediaList,
  type StoragePlan,
} from '../../../shared/media';
import { api, errorText, RequestError } from '../api';
import { ErrorText } from '../components';
import { when } from '../history';
import { useAction } from '../hooks';
import { uploadVideo, videoFacts, type VideoFacts } from '../media';
import { Link, navigate } from '../router';
import { count } from '../wallet';

function made(video: MediaInfo): string {
  if (video.status === 'pending') return 'Upload not finished';
  const transcript = video.transcript === 'done';
  if (transcript && video.frames > 0) return 'Has a transcript and key frames';
  if (transcript) return 'Has a transcript';
  return video.frames > 0 ? 'Has key frames' : 'Not analysed yet';
}

export function Videos({ user }: { user: User }) {
  const [list, setList] = useState<MediaList | null>(null);
  const [loadError, setLoadError] = useState('');

  const reload = useCallback(async () => {
    try {
      setList(await api<MediaList>('/media'));
      setLoadError('');
    } catch (failure) {
      setLoadError(errorText(failure));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  return (
    <>
      <h1>Videos</h1>
      <p className="muted">
        Upload a video to get its transcript and key frames, then ask Claude about it.
      </p>
      <ErrorText>{loadError}</ErrorText>
      {!list && !loadError && <p className="muted">Loading…</p>}
      {list && (
        <>
          {list.storageReady ? (
            <Uploader days={list.storage.retentionDays} onDone={reload} />
          ) : (
            <div className="panel warning">
              <p>Video upload is not switched on yet.</p>
              {user.role === 'admin' && (
                <p className="muted small">
                  Turn on R2 in Cloudflare, create a bucket, then set the R2_BUCKET build variable.
                  The steps are in docs/DEPLOY.md.
                </p>
              )}
            </div>
          )}
          <Space list={list} onDone={reload} />
          <h2>Your videos</h2>
          {list.media.length === 0 && <p className="muted">No videos yet.</p>}
          <ul className="rows">
            {list.media.map((video) => (
              <Row key={video.id} video={video} onChange={reload} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Row({ video, onChange }: { video: MediaInfo; onChange: () => Promise<void> }) {
  const action = useAction();
  const remove = () =>
    void action.run(async () => {
      await api(`/media/${video.id}`, 'DELETE');
      await onChange();
    });
  return (
    <li className="row wrap">
      <span>
        {video.status === 'ready' ? (
          <Link to={`/video?id=${video.id}`}>{video.filename}</Link>
        ) : (
          video.filename
        )}
        <small className="block muted">
          {`${clock(video.durationMs / 1000)}, ${sizeText(video.sizeBytes)}. ${made(video)}.`}
        </small>
        <small className="block muted">{`Deleted on ${when.format(video.expiresAt * 1000)}`}</small>
      </span>
      {video.status === 'pending' && (
        <button type="button" onClick={remove} disabled={action.busy}>
          Remove
        </button>
      )}
      <ErrorText>{action.error}</ErrorText>
    </li>
  );
}

function Uploader({ days, onDone }: { days: number; onDone: () => Promise<void> }) {
  const [picked, setPicked] = useState<{ file: File; facts: VideoFacts } | null>(null);
  const [rights, setRights] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const action = useAction();
  const stop = useRef<AbortController | null>(null);

  // Leaving the page stops the upload.
  useEffect(() => () => stop.current?.abort(), []);

  function choose(file: File | undefined) {
    setPicked(null);
    if (!file) return;
    void action.run(async () => {
      if (!videoType(file.type, file.name)) throw new Error('Choose an MP4, MOV or WebM video.');
      if (file.size > MAX_VIDEO_BYTES) {
        throw new Error(`That file is ${sizeText(file.size)}. The most is 300 MB.`);
      }
      const facts = await videoFacts(file);
      if (facts.durationMs >= MAX_VIDEO_SECONDS * 1000 + 1000) {
        throw new Error(`That video is ${clock(facts.durationMs / 1000)} long. The most is 15:00.`);
      }
      setPicked({ file, facts });
    });
  }

  function upload() {
    if (!picked) return;
    stop.current = new AbortController();
    setProgress(0);
    void action
      .run(async () => {
        const id = await uploadVideo(
          picked.file,
          picked.facts,
          (done, total) => setProgress(done / total),
          stop.current!.signal,
        );
        navigate(`/video?id=${id}`);
      })
      .then((worked) => {
        if (!worked) {
          setProgress(null);
          void onDone();
        }
      });
  }

  return (
    <div className="panel">
      <label className="field">
        <span>Choose a video</span>
        <input
          type="file"
          accept="video/mp4,video/quicktime,video/webm"
          disabled={progress !== null}
          onChange={(event) => choose(event.target.files?.[0])}
        />
        <small>{`MP4, MOV or WebM, up to 15 minutes and 300 MB. Deleted after ${days} days.`}</small>
      </label>
      {picked && (
        <>
          <p>
            {`${clock(picked.facts.durationMs / 1000)}, ${sizeText(picked.file.size)}, ${picked.facts.width}×${picked.facts.height}`}
          </p>
          <label className="check">
            <input type="checkbox" checked={rights} onChange={(e) => setRights(e.target.checked)} />
            <span>I made this video, or I have permission to use it.</span>
          </label>
          {progress === null ? (
            <button type="button" className="button" disabled={!rights || action.busy} onClick={upload}>
              Upload
            </button>
          ) : (
            <>
              <meter min={0} max={1} value={progress} aria-label="Upload progress" />
              <p className="muted small">
                {`Uploading, ${Math.round(progress * 100)}%. Keep this page open.`}
              </p>
              <button type="button" onClick={() => stop.current?.abort()}>
                Stop
              </button>
            </>
          )}
        </>
      )}
      <ErrorText>{action.error}</ErrorText>
    </div>
  );
}

function Space({ list, onDone }: { list: MediaList; onDone: () => Promise<void> }) {
  const { usedBytes, quotaBytes, plans } = list.storage;
  return (
    <div className="panel">
      <meter min={0} max={quotaBytes || 1} value={usedBytes} aria-label="Storage used" />
      <p className="muted small">{`${sizeText(usedBytes)} of ${sizeText(quotaBytes)} storage used`}</p>
      {plans.length > 0 && (
        <details>
          <summary>Get more storage</summary>
          <p className="muted small">
            Paid with Purchased Credits. It does not change how long videos are kept.
          </p>
          <ul className="rows">
            {plans.map((plan) => (
              <Plan key={plan.id} plan={plan} onDone={onDone} />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Plan({ plan, onDone }: { plan: StoragePlan; onDone: () => Promise<void> }) {
  const [asking, setAsking] = useState<string | null>(null);
  const action = useAction();
  const buy = () =>
    void action.run(async () => {
      try {
        await api('/media/storage', 'POST', {
          planId: plan.id,
          expectedCredits: plan.credits,
          requestId: asking,
        });
      } catch (failure) {
        // A refusal ends that attempt. Only a lost connection keeps the same id, so
        // that trying again cannot pay twice.
        if (failure instanceof RequestError && failure.status) setAsking(crypto.randomUUID());
        throw failure;
      }
      setAsking(null);
      await onDone();
    });
  return (
    <li className="row wrap">
      <span>
        {plan.label}
        <small className="block muted">{`${count(plan.credits)} Credits`}</small>
      </span>
      {asking === null ? (
        <button type="button" onClick={() => setAsking(crypto.randomUUID())}>
          Buy
        </button>
      ) : (
        <span className="actions">
          <button type="button" className="button" onClick={buy} disabled={action.busy}>
            {`Pay ${count(plan.credits)} Credits`}
          </button>
          <button type="button" onClick={() => setAsking(null)}>
            Cancel
          </button>
        </span>
      )}
      <ErrorText>{action.error}</ErrorText>
    </li>
  );
}
