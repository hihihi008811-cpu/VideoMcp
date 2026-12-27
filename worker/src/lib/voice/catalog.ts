// The voice library: syncing provider lists, searching, favorites and recent voices.
import {
  searchable,
  type AdminVoiceModel,
  type AdminVoices,
  type ProviderId,
  type Voice,
  type VoiceFacets,
  type VoiceFilters,
  type VoicePage,
} from '../../../../shared/voices';
import type { Env } from '../../env';
import { ApiError, now } from '../http';
import { configuredProviders, PROVIDERS, type Engine } from './providers';

const PAGE = 30;
const MAX_FAVORITES = 200;
const MAX_RECENT = 30;

/** Voices that may be shown and used. */
const VISIBLE = `p.available = 1 AND m.enabled = 1 AND m.commercial_use <> 'forbidden'`;

function languageName(code: string, locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(code) ?? '';
  } catch {
    return '';
  }
}

const ACCENT_WORDS = {
  north: 'northern mien bac giong bac',
  central: 'central mien trung giong trung',
  south: 'southern mien nam giong nam',
};

/** Rebuilt after any change, so opening the library does not count thousands of rows. */
const facetStatements = (db: D1Database) => [
  db.prepare('DELETE FROM voice_facets'),
  db.prepare(
    `INSERT INTO voice_facets (provider_id, language, gender, accent, voices)
     SELECT m.provider_id, p.language, p.gender, COALESCE(p.accent, ''), COUNT(*)
     FROM voice_profiles p JOIN voice_models m ON m.id = p.model_id
     WHERE ${VISIBLE} GROUP BY 1, 2, 3, 4`,
  ),
];

/**
 * Copies a provider's own voice list into the library. Voices it no longer reports are
 * hidden, not deleted, so favorites survive if they come back.
 */
export async function syncVoices(env: Env, providerId: unknown, at = now()): Promise<number> {
  const provider = PROVIDERS[providerId as ProviderId];
  if (!provider || !Object.hasOwn(PROVIDERS, providerId as string)) {
    throw new ApiError(404, 'not_found', 'Unknown provider.');
  }
  if (!provider.configured(env)) {
    throw new ApiError(503, 'not_configured', `${provider.name} needs its API key first.`);
  }
  const catalog = await provider.listVoices(env).catch((error) => {
    if (error instanceof ApiError) throw error;
    console.error(error);
    throw new ApiError(502, 'provider_failed', `Could not read the list from ${provider.name}.`);
  });
  if (catalog.voices.length === 0) {
    throw new ApiError(502, 'provider_failed', 'The provider listed no voices. Nothing changed.');
  }

  const models = catalog.models.map((model) => ({
    id: `${provider.id}:${model.key}`,
    name: model.name,
    rate: model.rateOperation,
    use: model.commercialUse,
    on: model.enabledByDefault ? 1 : 0,
    licenseName: model.licenseName,
    licenseUrl: model.licenseUrl,
    note: model.licenseNote,
    speed: model.engine.speed ? 1 : 0,
    pitch: model.engine.pitch ? 1 : 0,
    engine: JSON.stringify(model.engine),
  }));
  const names = new Map<string, string>();
  const describe = (code: string) => {
    let words = names.get(code);
    if (words === undefined) {
      words = `${code} ${languageName(code, 'en')} ${languageName(code, 'vi')}`;
      if (code === 'mul') words += ' vietnamese tiếng việt english tiếng anh';
      names.set(code, words);
    }
    return words;
  };
  const voices = catalog.voices.map((voice) => {
    const id = `${provider.id}:${voice.modelKey}:${voice.externalId}`;
    // Voices that speak many languages come right after the Vietnamese ones.
    const rank = voice.language.startsWith('vi')
      ? '0'
      : voice.language === 'mul'
        ? '0|~'
        : voice.language.startsWith('en')
          ? '1'
          : '2';
    const accent = voice.accent ? ACCENT_WORDS[voice.accent] : '';
    return {
      id,
      model: `${provider.id}:${voice.modelKey}`,
      external: voice.externalId,
      name: voice.name,
      language: voice.language,
      accent: voice.accent,
      gender: voice.gender,
      search: searchable(
        `${voice.name} ${describe(voice.language)} ${accent} ${provider.name} ${voice.modelKey}`,
      ),
      sort: `${rank}|${voice.language}|${voice.accent ?? ''}|${searchable(voice.name)}|${id}`,
    };
  });

  const field = (name: string) => `json_extract(value, '$.${name}')`;
  // One statement per table with the rows as JSON: far less CPU than a statement per voice.
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO voice_models (id, provider_id, name, version, rate_operation, commercial_use,
         enabled, license_name, license_url, license_note, supports_speed, supports_pitch,
         engine_json)
       SELECT ${field('id')}, ?2, ${field('name')}, '1', ${field('rate')}, ${field('use')},
         ${field('on')}, ${field('licenseName')}, ${field('licenseUrl')}, ${field('note')},
         ${field('speed')}, ${field('pitch')}, ${field('engine')}
       FROM json_each(?1) WHERE true
       ON CONFLICT (id) DO UPDATE SET
         name = excluded.name, rate_operation = excluded.rate_operation, commercial_use = excluded.commercial_use,
         license_name = excluded.license_name, license_url = excluded.license_url,
         license_note = excluded.license_note, supports_speed = excluded.supports_speed,
         supports_pitch = excluded.supports_pitch, engine_json = excluded.engine_json`,
    ).bind(JSON.stringify(models), provider.id),
    env.DB.prepare(
      `INSERT INTO voice_profiles (id, model_id, external_voice_id, display_name, language,
         accent, gender, search_text, sort_key, available, last_checked_at)
       SELECT ${field('id')}, ${field('model')}, ${field('external')}, ${field('name')},
         ${field('language')}, ${field('accent')}, ${field('gender')}, ${field('search')},
         ${field('sort')}, 1, ?2
       FROM json_each(?1) WHERE true
       ON CONFLICT (model_id, external_voice_id) DO UPDATE SET
         display_name = excluded.display_name, language = excluded.language,
         accent = excluded.accent, gender = excluded.gender,
         search_text = excluded.search_text, sort_key = excluded.sort_key,
         available = 1, last_checked_at = excluded.last_checked_at`,
    ).bind(JSON.stringify(voices), at),
    env.DB.prepare(
      `UPDATE voice_profiles SET available = 0
       WHERE last_checked_at <> ?1
         AND model_id IN (SELECT id FROM voice_models WHERE provider_id = ?2)`,
    ).bind(at, provider.id),
    env.DB.prepare('UPDATE voice_providers SET synced_at = ?1 WHERE id = ?2').bind(at, provider.id),
    ...facetStatements(env.DB),
  ]);
  return voices.length;
}

interface VoiceRow {
  id: string;
  name: string;
  language: string;
  accent: Voice['accent'];
  gender: Voice['gender'];
  provider: ProviderId;
  model: string;
  operation: string;
  creditsPer1000: number;
  engine: string;
  external: string;
  sort: string;
  licenseName: string;
  licenseUrl: string;
  licenseNote: string;
  favorite: number;
}

const COLUMNS = `p.id, p.display_name AS name, p.language, p.accent, p.gender,
  m.provider_id AS provider, m.name AS model, m.rate_operation AS operation,
  r.credits AS creditsPer1000, m.engine_json AS engine, p.external_voice_id AS external,
  p.sort_key AS sort, m.license_name AS licenseName, m.license_url AS licenseUrl,
  m.license_note AS licenseNote,
  EXISTS (SELECT 1 FROM voice_favorites f WHERE f.voice_id = p.id AND f.user_id = ?) AS favorite`;

const FROM = `FROM voice_profiles p
  JOIN voice_models m ON m.id = p.model_id
  JOIN credit_rates r ON r.operation = m.rate_operation`;

const USABLE = `${VISIBLE} AND m.provider_id IN (SELECT value FROM json_each(?))`;

function toVoice(row: VoiceRow): Voice {
  const engine = JSON.parse(row.engine) as Engine;
  const onDevice = row.provider === 'piper';
  return {
    id: row.id,
    name: row.name,
    language: row.language,
    accent: row.accent,
    gender: row.gender,
    provider: row.provider,
    model: row.model,
    engine: onDevice ? 'device' : 'server',
    operation: row.operation,
    creditsPer1000: row.creditsPer1000,
    speed: engine.speed ?? null,
    pitch: engine.pitch ?? null,
    maxCharacters: engine.maxCharacters ?? null,
    sampleUrl: onDevice ? `${engine.sampleBase}${row.external}.mp3` : null,
    favorite: Boolean(row.favorite),
    license: { name: row.licenseName, url: row.licenseUrl, note: row.licenseNote },
    device: onDevice
      ? {
          modelUrl: engine.modelUrl!,
          configUrl: engine.configUrl!,
          speaker: Number(row.external),
          sizeBytes: engine.sizeBytes ?? 0,
        }
      : null,
  };
}

/** What a server voice needs in order to be spoken. Never sent to the browser. */
export async function findVoice(env: Env, userId: string, id: unknown) {
  const row = await env.DB.prepare(`SELECT ${COLUMNS} ${FROM} WHERE p.id = ? AND ${USABLE}`)
    .bind(userId, typeof id === 'string' ? id : '', JSON.stringify(configuredProviders(env)))
    .first<VoiceRow>();
  if (!row) {
    throw new ApiError(404, 'voice_unavailable', 'That voice is not available.');
  }
  return { voice: toVoice(row), external: row.external };
}

export async function searchVoices(
  env: Env,
  userId: string,
  filters: VoiceFilters,
): Promise<VoicePage> {
  const limit = Math.min(Math.max(Math.trunc(filters.limit ?? PAGE) || PAGE, 1), PAGE);
  const where = [USABLE];
  const params: unknown[] = [userId];
  let join = '';
  if (filters.list === 'favorites') {
    join = 'JOIN voice_favorites mine ON mine.voice_id = p.id AND mine.user_id = ?';
    params.push(userId);
  } else if (filters.list === 'recent') {
    join = 'JOIN voice_recent mine ON mine.voice_id = p.id AND mine.user_id = ?';
    params.push(userId);
  }
  params.push(JSON.stringify(configuredProviders(env)));

  const exact = (column: string, value: string | undefined) => {
    if (!value) return;
    where.push(`${column} = ?`);
    params.push(value.slice(0, 20));
  };
  // A voice that speaks many languages matches every language.
  if (filters.language) {
    where.push("(p.language = ? OR p.language = 'mul')");
    params.push(filters.language.slice(0, 20));
  }
  exact('p.gender', filters.gender);
  exact('p.accent', filters.accent);
  exact('m.provider_id', filters.provider);
  for (const word of searchable(filters.q ?? '').split(/\s+/).filter(Boolean).slice(0, 6)) {
    where.push('instr(p.search_text, ?) > 0');
    params.push(word.slice(0, 40));
  }
  const recent = filters.list === 'recent';
  if (filters.cursor && !recent) {
    where.push('p.sort_key > ?');
    params.push(filters.cursor.slice(0, 300));
  }

  const { results } = await env.DB.prepare(
    `SELECT ${COLUMNS} ${FROM} ${join} WHERE ${where.join(' AND ')}
     ORDER BY ${recent ? 'mine.last_used_at DESC, p.sort_key' : 'p.sort_key'} LIMIT ?`,
  )
    .bind(...params, limit + 1)
    .all<VoiceRow>();

  const shown = results.slice(0, limit);
  return {
    voices: shown.map(toVoice),
    next: !recent && results.length > limit ? shown[shown.length - 1]!.sort : null,
  };
}

export async function voiceFacets(env: Env): Promise<VoiceFacets> {
  const configured = configuredProviders(env);
  const [{ results }, limit] = await Promise.all([
    env.DB.prepare(
      'SELECT provider_id AS provider, language, gender, accent, voices FROM voice_facets',
    ).all<{
      provider: ProviderId;
      language: string;
      gender: string;
      accent: string;
      voices: number;
    }>(),
    env.DB.prepare(`SELECT value FROM app_settings WHERE key = 'voice_max_characters'`).first<{
      value: number;
    }>(),
  ]);
  const usable = results.filter((row) => configured.includes(row.provider));
  const languages = new Map<string, number>();
  for (const row of usable) {
    languages.set(row.language, (languages.get(row.language) ?? 0) + row.voices);
  }
  const rank = (code: string) => (code.startsWith('vi') ? 0 : code.startsWith('en') ? 1 : 2);
  return {
    total: usable.reduce((sum, row) => sum + row.voices, 0),
    providers: Object.values(PROVIDERS).map((provider) => ({
      id: provider.id,
      name: provider.name,
      configured: configured.includes(provider.id),
      voices: usable
        .filter((row) => row.provider === provider.id)
        .reduce((sum, row) => sum + row.voices, 0),
    })),
    languages: [...languages]
      .map(([code, voices]) => ({ code, voices }))
      .sort((a, b) => rank(a.code) - rank(b.code) || a.code.localeCompare(b.code)),
    genders: [...new Set(usable.map((row) => row.gender))].sort(),
    accents: ['north', 'central', 'south'].filter((accent) =>
      usable.some((row) => row.accent === accent),
    ),
    maxCharacters: limit?.value ?? 2000,
  };
}

export async function setFavorite(
  env: Env,
  userId: string,
  voiceId: string,
  favorite: boolean,
  at = now(),
): Promise<void> {
  if (!favorite) {
    await env.DB.prepare('DELETE FROM voice_favorites WHERE user_id = ?1 AND voice_id = ?2')
      .bind(userId, voiceId)
      .run();
    return;
  }
  await findVoice(env, userId, voiceId);
  const added = await env.DB.prepare(
    `INSERT INTO voice_favorites (user_id, voice_id, created_at)
     SELECT ?1, ?2, ?3
     WHERE (SELECT COUNT(*) FROM voice_favorites WHERE user_id = ?1) < ?4
       OR EXISTS (SELECT 1 FROM voice_favorites WHERE user_id = ?1 AND voice_id = ?2)
     ON CONFLICT (user_id, voice_id) DO UPDATE SET created_at = created_at
     RETURNING voice_id`,
  )
    .bind(userId, voiceId, at, MAX_FAVORITES)
    .first();
  if (!added) {
    throw new ApiError(409, 'favorite_limit', `You can keep up to ${MAX_FAVORITES} favorites.`);
  }
}

export async function markRecent(
  db: D1Database,
  userId: string,
  voiceId: string,
  at = now(),
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO voice_recent (user_id, voice_id, last_used_at) VALUES (?1, ?2, ?3)
         ON CONFLICT (user_id, voice_id) DO UPDATE SET last_used_at = excluded.last_used_at`,
      )
      .bind(userId, voiceId, at),
    db
      .prepare(
        `DELETE FROM voice_recent WHERE user_id = ?1 AND voice_id NOT IN
           (SELECT voice_id FROM voice_recent WHERE user_id = ?1
              ORDER BY last_used_at DESC, rowid DESC LIMIT ?2)`,
      )
      .bind(userId, MAX_RECENT),
  ]);
}

export async function adminVoices(env: Env): Promise<AdminVoices> {
  const [facets, synced, models] = await Promise.all([
    voiceFacets(env),
    env.DB.prepare('SELECT id, synced_at AS syncedAt FROM voice_providers').all<{
      id: string;
      syncedAt: number | null;
    }>(),
    env.DB.prepare(
      `SELECT m.id, m.provider_id AS provider, m.name, m.commercial_use AS commercialUse,
         m.enabled, m.license_name AS licenseName, m.license_url AS licenseUrl,
         m.license_note AS licenseNote,
         (SELECT COUNT(*) FROM voice_profiles p WHERE p.model_id = m.id AND p.available = 1)
           AS voices
       FROM voice_models m
       ORDER BY m.provider_id, m.enabled DESC, voices DESC, m.name`,
    ).all<AdminVoiceModel>(),
  ]);
  return {
    providers: facets.providers.map((provider) => ({
      ...provider,
      syncedAt: synced.results.find((row) => row.id === provider.id)?.syncedAt ?? null,
    })),
    models: models.results,
  };
}

/** Switching a model on means the admin accepts its licence. */
export async function setModelsEnabled(
  db: D1Database,
  ids: unknown,
  enabled: unknown,
  accepted: unknown,
): Promise<void> {
  if (
    !Array.isArray(ids) ||
    ids.length < 1 ||
    ids.length > 200 ||
    !ids.every((id) => typeof id === 'string') ||
    typeof enabled !== 'boolean'
  ) {
    throw new ApiError(400, 'invalid_models', 'Choose which models to change.');
  }
  if (enabled && accepted !== true) {
    throw new ApiError(400, 'not_confirmed', 'Confirm that you have read and accept the licence.');
  }
  await db.batch([
    db
      .prepare(
        `UPDATE voice_models SET enabled = ?1
         WHERE id IN (SELECT value FROM json_each(?2)) AND commercial_use <> 'forbidden'`,
      )
      .bind(enabled ? 1 : 0, JSON.stringify(ids)),
    ...facetStatements(db),
  ]);
}
