import type { Env } from '../env';
import { constantTimeEqual, hmac, randomToken } from './crypto';
import { ApiError } from './http';

export function requirePepper(env: Env): string {
  if (!env.AUTH_PEPPER || env.AUTH_PEPPER.length < 32) {
    throw new ApiError(
      503,
      'not_configured',
      'Sign-in is not configured. The site owner must set the AUTH_PEPPER secret (32+ characters).',
    );
  }
  return env.AUTH_PEPPER;
}

export async function hashClientKey(pepper: string, clientKey: string) {
  const salt = randomToken(16);
  return { salt, hash: await hmac(pepper, `${salt}:${clientKey}`) };
}

export async function verifyClientKey(
  pepper: string,
  clientKey: string,
  salt: string,
  hash: string,
): Promise<boolean> {
  return constantTimeEqual(await hmac(pepper, `${salt}:${clientKey}`), hash);
}

/** Identifies a deleted account's email without storing the email. */
export function identityHash(pepper: string, email: string): Promise<string> {
  return hmac(pepper, `identity:${email}`);
}
