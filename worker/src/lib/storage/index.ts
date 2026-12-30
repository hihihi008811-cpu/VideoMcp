// Picks the file store from the Worker's settings.
//
// STORAGE_PROVIDER chooses where new uploads go: "b2", or "r2" (also when unset). Each video
// remembers its store, so files already uploaded stay where they are and are never moved.
// Problems are reported by setting name only; values never leave the Worker.

import type { Env } from '../../env';
import { ApiError } from '../http';
import { b2Storage, type B2Config } from './b2';
import { r2Storage } from './r2';
import type { ObjectStorage, Provider } from './types';

export type { ObjectStorage, Provider, UploadedPart } from './types';

const PROVIDERS: Provider[] = ['r2', 'b2'];

/** null: STORAGE_PROVIDER holds a name the app does not know. */
export function chosenProvider(env: Env): Provider | null {
  const name = env.STORAGE_PROVIDER?.trim().toLowerCase() || 'r2';
  return PROVIDERS.find((provider) => provider === name) ?? null;
}

export function b2Config(env: Env): { config: B2Config } | { problems: string[] } {
  const value = {
    B2_ENDPOINT: env.B2_ENDPOINT?.trim() ?? '',
    B2_REGION: env.B2_REGION?.trim() ?? '',
    B2_BUCKET: env.B2_BUCKET?.trim() ?? '',
    B2_KEY_ID: env.B2_KEY_ID?.trim() ?? '',
    B2_APPLICATION_KEY: env.B2_APPLICATION_KEY?.trim() ?? '',
  };
  const problems = Object.entries(value)
    .filter(([, text]) => !text)
    .map(([name]) => `${name} is missing.`);

  let endpoint: URL | null = null;
  if (value.B2_ENDPOINT) {
    const text = value.B2_ENDPOINT;
    try {
      // B2 shows the endpoint without "https://", so that is accepted too.
      endpoint = new URL(text.includes('://') ? text : `https://${text}`);
    } catch {
      // Reported below.
    }
    if (!endpoint || endpoint.protocol !== 'https:' || endpoint.pathname !== '/' || endpoint.search) {
      problems.push('B2_ENDPOINT must look like https://s3.<region>.backblazeb2.com.');
      endpoint = null;
    }
  }
  const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(endpoint?.host ?? '')?.[1];
  if (region && value.B2_REGION && region !== value.B2_REGION) {
    problems.push('B2_REGION does not match B2_ENDPOINT.');
  }
  if (value.B2_BUCKET && !/^[A-Za-z0-9-]{6,63}$/.test(value.B2_BUCKET)) {
    problems.push('B2_BUCKET must be the bucket name alone.');
  }
  if (problems.length || !endpoint) return { problems };
  return {
    config: {
      endpoint: endpoint.origin,
      region: value.B2_REGION,
      bucket: value.B2_BUCKET,
      keyId: value.B2_KEY_ID,
      applicationKey: value.B2_APPLICATION_KEY,
    },
  };
}

/** The store that holds files marked `provider`, or null while it is not set up. */
export function storageFor(env: Env, provider: string): ObjectStorage | null {
  if (provider === 'r2') return env.MEDIA ? r2Storage(env.MEDIA) : null;
  if (provider !== 'b2') return null;
  const b2 = b2Config(env);
  return 'config' in b2 ? b2Storage(b2.config) : null;
}

const off = () =>
  new ApiError(503, 'storage_off', 'The site owner has not turned on video storage yet.');

export function requireStorage(env: Env, provider: string): ObjectStorage {
  const storage = storageFor(env, provider);
  if (!storage) throw off();
  return storage;
}

/** Where a new upload goes. Never falls back to another store than the chosen one. */
export function uploadStorage(env: Env): { provider: Provider; storage: ObjectStorage } {
  const provider = chosenProvider(env);
  if (!provider) throw off();
  return { provider, storage: requireStorage(env, provider) };
}

export function storageReady(env: Env): boolean {
  const provider = chosenProvider(env);
  return provider !== null && storageFor(env, provider) !== null;
}

/** The stores that files can be read and removed from right now. */
export const configuredProviders = (env: Env): Provider[] =>
  PROVIDERS.filter((provider) => storageFor(env, provider));

/** What keeps the chosen store from working, for the admin page. */
export function storageProblems(env: Env): string[] {
  const provider = chosenProvider(env);
  if (!provider) return ['STORAGE_PROVIDER must be b2 or r2.'];
  if (provider === 'r2') return env.MEDIA ? [] : ['The R2 bucket is not connected.'];
  const b2 = b2Config(env);
  return 'problems' in b2 ? b2.problems : [];
}
