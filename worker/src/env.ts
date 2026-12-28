import type { User } from '../../shared/api';

export interface Env {
  DB: D1Database;
  AUTH_PEPPER?: string;
  INVITE_CODE?: string;
  /** The account customers transfer to, shown as a QR code. */
  PAY_ACCOUNT?: string;
  /** Bank short name as listed by vietqr.app, e.g. Vietcombank. */
  PAY_BANK?: string;
  PAY_ACCOUNT_NAME?: string;
  /** Older names for the three above, still read. */
  SEPAY_ACCOUNT?: string;
  SEPAY_BANK?: string;
  SEPAY_ACCOUNT_NAME?: string;
  /** Automatic SePay crediting: off unless this is 'on' and the secret is set. */
  SEPAY_AUTO_CREDIT?: string;
  SEPAY_WEBHOOK_SECRET?: string;
  /** Voice providers. A provider without its key shows as not configured. */
  GOOGLE_TTS_API_KEY?: string;
  FPT_TTS_API_KEY?: string;
  /** Google AI Studio key, for the voices that act emotion tags. */
  GEMINI_API_KEY?: string;
  /** R2 bucket for uploaded videos. Absent until the owner turns R2 on. */
  MEDIA?: R2Bucket;
  /** Workers AI, used for speech-to-text. */
  AI?: { run(model: string, inputs: Record<string, unknown>): Promise<unknown> };
}

export interface AppContext {
  Bindings: Env;
  Variables: { user: User };
}
