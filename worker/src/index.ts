import { app } from './app';
import type { Env } from './env';
import { cleanup, cleanupMedia } from './lib/cleanup';

export default {
  fetch: app.fetch,
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(cleanup(env.DB));
    ctx.waitUntil(cleanupMedia(env));
  },
} satisfies ExportedHandler<Env>;
