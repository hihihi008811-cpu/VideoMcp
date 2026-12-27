import { Hono } from 'hono';
import type { VoiceFilters } from '../../../shared/voices';
import type { AppContext } from '../env';
import { ApiError, readJson } from '../lib/http';
import { rateLimit } from '../lib/rateLimit';
import { requireUser } from '../lib/session';
import { findVoice, markRecent, searchVoices, setFavorite, voiceFacets } from '../lib/voice/catalog';
import { voiceFile } from '../lib/voice/files';
import { generate, getClip, listClips, preview } from '../lib/voice/speech';

export const voiceRoutes = new Hono<AppContext>();
voiceRoutes.use('*', requireUser);

voiceRoutes.get('/', async (c) => {
  const q = c.req.query();
  const filters: VoiceFilters = {
    q: q.q?.slice(0, 100),
    language: q.language,
    gender: q.gender,
    accent: q.accent,
    provider: q.provider,
    list: q.list === 'favorites' || q.list === 'recent' ? q.list : 'all',
    cursor: q.cursor,
  };
  return c.json(await searchVoices(c.env, c.get('user').id, filters));
});

voiceRoutes.get('/facets', async (c) => c.json({ facets: await voiceFacets(c.env) }));

voiceRoutes.get('/clips', async (c) =>
  c.json({ clips: await listClips(c.env.DB, c.get('user').id) }),
);

voiceRoutes.get('/clips/:id', async (c) =>
  c.json({ clip: await getClip(c.env.DB, c.get('user').id, c.req.param('id')) }),
);

voiceRoutes.post('/speech', async (c) => {
  const body = await readJson(c);
  const result = await generate(
    c.env,
    c.get('user').id,
    {
      voiceId: body.voiceId,
      text: body.text,
      speed: body.speed,
      pitch: body.pitch,
      expectedCredits: body.expectedCredits,
      requestId: body.requestId,
    },
    'web',
  );
  return c.json(result);
});

// Voice ids travel in the body or query: they contain characters that do not fit a path.
voiceRoutes.get('/one', async (c) =>
  c.json({ voice: (await findVoice(c.env, c.get('user').id, c.req.query('id'))).voice }),
);

voiceRoutes.post('/preview', async (c) => {
  const { voiceId } = await readJson(c);
  const audio = await preview(c.env, c.get('user').id, voiceId);
  return c.json({ contentType: audio.contentType, audio: audio.base64 });
});

// The model, settings and sample of a voice that runs on the device.
voiceRoutes.get('/file/:kind', async (c) => {
  const userId = c.get('user').id;
  await rateLimit(c.env.DB, `voicefile:${userId}`, 120, 600);
  return voiceFile(c.env, userId, c.req.query('voice'), c.req.param('kind'), c.req.header('range'));
});

voiceRoutes.put('/favorite', async (c) => {
  const { voiceId, favorite } = await readJson(c);
  if (typeof voiceId !== 'string' || typeof favorite !== 'boolean') {
    throw new ApiError(400, 'invalid_favorite', 'Choose a voice.');
  }
  await setFavorite(c.env, c.get('user').id, voiceId, favorite);
  return c.json({ ok: true });
});

// A device voice is made without the server, so the page reports that it was used.
voiceRoutes.post('/used', async (c) => {
  const { voiceId } = await readJson(c);
  const userId = c.get('user').id;
  const { voice } = await findVoice(c.env, userId, voiceId);
  await markRecent(c.env.DB, userId, voice.id);
  return c.json({ ok: true });
});
