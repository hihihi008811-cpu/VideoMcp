import type { User } from '../../shared/api';

export interface Env {
  DB: D1Database;
  AUTH_PEPPER?: string;
  INVITE_CODE?: string;
}

export interface AppContext {
  Bindings: Env;
  Variables: { user: User };
}
