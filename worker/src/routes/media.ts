// Uploading, analysing and deleting one's own videos.

import { Hono } from 'hono';
import type { MediaList } from '../../../shared/media';
import type { AppContext } from '../env';
import { cancelTranscript, saveFrames, startTranscript, transcribePart } from '../lib/analysis';
import { ApiError, readJson } from '../lib/http';
import {
  completeUpload,
  createUpload,
  deleteMedia,
  listMedia,
  mediaDetail,
  storageOf,
  uploadPart,
} from '../lib/media';
import { signedIn } from '../lib/session';
import { storageReady } from '../lib/storage';
import { buyStorage } from '../lib/storagePlans';

export const mediaRoutes = new Hono<AppContext>();
// One upload is many requests, so it has more room than other changes.
mediaRoutes.use('*', signedIn('media', 200));

mediaRoutes.get('/', async (c) => {
  const userId = c.get('user').id;
  const list: MediaList = {
    storageReady: storageReady(c.env),
    transcriptionReady: Boolean(c.env.AI),
    media: await listMedia(c.env.DB, userId),
    storage: await storageOf(c.env.DB, userId),
  };
  return c.json(list);
});

mediaRoutes.post('/', async (c) =>
  c.json(await createUpload(c.env, c.get('user').id, await readJson(c)), 201),
);

mediaRoutes.post('/storage', async (c) => {
  await buyStorage(c.env, c.get('user').id, await readJson(c));
  return c.json({ storage: await storageOf(c.env.DB, c.get('user').id) });
});

mediaRoutes.get('/:id', async (c) =>
  c.json({ media: await mediaDetail(c.env, c.get('user').id, c.req.param('id')) }),
);

mediaRoutes.delete('/:id', async (c) => {
  await deleteMedia(c.env, c.get('user').id, c.req.param('id'));
  return c.json({ ok: true });
});

mediaRoutes.put('/:id/parts/:number', async (c) => {
  const number = Number(c.req.param('number'));
  await uploadPart(c.env, c.get('user').id, c.req.param('id'), number, c.req.raw);
  return c.json({ ok: true });
});

mediaRoutes.post('/:id/complete', async (c) =>
  c.json({ media: await completeUpload(c.env, c.get('user').id, c.req.param('id')) }),
);

mediaRoutes.post('/:id/transcript', async (c) =>
  c.json(await startTranscript(c.env, c.get('user').id, c.req.param('id'), await readJson(c))),
);

// The body is the chunk's WAV as Base64 text: passed to the model as it is, which
// keeps the Worker's own processing small.
mediaRoutes.put('/:id/transcript/parts/:number', async (c) => {
  if (!c.req.header('content-type')?.startsWith('text/plain')) {
    throw new ApiError(415, 'text_required', 'Send the sound as text.');
  }
  return c.json(
    await transcribePart(
      c.env,
      c.get('user').id,
      c.req.param('id'),
      Number(c.req.param('number')),
      Number(c.req.query('start') ?? NaN),
      await c.req.text(),
    ),
  );
});

mediaRoutes.delete('/:id/transcript', async (c) => {
  await cancelTranscript(c.env, c.get('user').id, c.req.param('id'));
  return c.json({ ok: true });
});

mediaRoutes.post('/:id/frames', async (c) => {
  const form = await c.req.formData().catch(() => null);
  if (!form) throw new ApiError(400, 'invalid_frames', 'The pictures could not be read.');
  await saveFrames(c.env, c.get('user').id, c.req.param('id'), form);
  return c.json({ ok: true });
});
