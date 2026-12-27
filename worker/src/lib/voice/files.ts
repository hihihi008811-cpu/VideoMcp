// Passes a device voice's files from Hugging Face through this site, so the phone only has
// to reach one server. The file is streamed, never held in the Worker.
import type { Env } from '../../env';
import { ApiError } from '../http';
import { findVoice } from './catalog';
import { PIPER } from './providers';

const TYPES = { model: 'application/octet-stream', config: 'application/json', sample: 'audio/mpeg' };
export type VoiceFile = keyof typeof TYPES;

export async function voiceFile(
  env: Env,
  userId: string,
  voiceId: unknown,
  kind: string,
  range?: string,
): Promise<Response> {
  if (!Object.hasOwn(TYPES, kind)) throw new ApiError(404, 'not_found', 'Not found.');
  const { voice } = await findVoice(env, userId, voiceId);
  const url = {
    model: voice.device?.modelUrl,
    config: voice.device?.configUrl,
    sample: voice.sampleUrl,
  }[kind as VoiceFile];
  // Only ever the one repository the library was built from.
  // Compared after parsing, so a path with '..' cannot climb out.
  if (!url || !new URL(url).href.startsWith(`${PIPER}/`)) {
    throw new ApiError(404, 'not_found', 'Not found.');
  }

  // No time limit: a large file on a slow phone takes minutes.
  const upstream = await fetch(url, { headers: range ? { range } : {} }).catch((error) => {
    console.error(error);
    return null;
  });
  if (!upstream?.ok || !upstream.body) {
    throw new ApiError(
      502,
      'provider_failed',
      `Hugging Face did not send the voice file (${upstream?.status ?? 'no answer'}).`,
    );
  }
  const headers = new Headers({ 'content-type': TYPES[kind as VoiceFile] });
  const part = upstream.headers.get('content-range');
  if (part) headers.set('content-range', part);
  return new Response(upstream.body, { status: upstream.status, headers });
}
