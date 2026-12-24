// The expensive password hashing runs in the browser: the Workers free plan allows
// only 10 ms of CPU per request. The server then stores a keyed hash of this result,
// so a stolen database still costs an attacker the full work below for every guess.
import { base64url } from './encoding';
import { normalizeEmail } from './validation';

export const KDF_ITERATIONS = 600_000;

export async function deriveClientKey(email: string, password: string): Promise<string> {
  const encoder = new TextEncoder();
  // NFKC: Vietnamese keyboards may type the same letters as different code points.
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password.normalize('NFKC')),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: encoder.encode(`videomcp:v1:${normalizeEmail(email)}`),
      iterations: KDF_ITERATIONS,
    },
    material,
    256,
  );
  return base64url(new Uint8Array(bits));
}
