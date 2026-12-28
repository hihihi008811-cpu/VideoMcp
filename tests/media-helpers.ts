// Small inputs shared by the video tests.
import { base64 } from '../shared/encoding';
import { SAMPLE_RATE, wavBytes } from '../shared/media';

/** `size` bytes that start the way an MP4 file does. */
export function MP4(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([0, 0, 0, 24, ...Buffer.from('ftypmp42')].slice(0, size));
  return bytes;
}

/** A chunk of silence as the browser would send it. */
export const seconds = (length: number): string =>
  base64(wavBytes(new Float32Array(length * SAMPLE_RATE)));

type Range = { start: number; end: number } | null | 'refused';

export const byteRangeCases: [string | undefined, number, Range][] = [
  [undefined, 100, null],
  ['bytes=0-', 100, { start: 0, end: 99 }],
  ['bytes=10-19', 100, { start: 10, end: 19 }],
  ['bytes=90-500', 100, { start: 90, end: 99 }],
  ['bytes=-10', 100, { start: 90, end: 99 }],
  ['bytes=-500', 100, { start: 0, end: 99 }],
  ['bytes=0-1,4-5', 100, null],
  ['items=1-2', 100, null],
  ['bytes=100-', 100, 'refused'],
  ['bytes=9-3', 100, 'refused'],
];
