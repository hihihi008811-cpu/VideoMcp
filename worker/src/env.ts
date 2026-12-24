import type { User } from '../../shared/api';

export interface Env {
  DB: D1Database;
  AUTH_PEPPER?: string;
  INVITE_CODE?: string;
  /** SePay webhook HMAC-SHA256 secret key. */
  SEPAY_WEBHOOK_SECRET?: string;
  /** Account (or virtual account) number customers transfer to. */
  SEPAY_ACCOUNT?: string;
  /** Bank short name as listed by vietqr.app, e.g. Vietcombank. */
  SEPAY_BANK?: string;
  SEPAY_ACCOUNT_NAME?: string;
}

export interface AppContext {
  Bindings: Env;
  Variables: { user: User };
}
