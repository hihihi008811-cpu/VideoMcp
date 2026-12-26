import { Hono } from 'hono';
import type { CreditPackage } from '../../../shared/payments';
import type { AppContext } from '../env';
import { ApiError, now, readJson } from '../lib/http';
import {
  applyTransfer,
  claimOrder,
  createOrder,
  getOrder,
  listOrders,
  paymentConfig,
  webhookConfig,
} from '../lib/payments';
import { rateLimit } from '../lib/rateLimit';
import { parseTransaction, verifySignature } from '../lib/sepay';
import { requireUser } from '../lib/session';

export const paymentRoutes = new Hono<AppContext>();
paymentRoutes.use('*', requireUser);

paymentRoutes.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id, amount_vnd AS amountVnd, credits FROM credit_packages
     WHERE active = 1 ORDER BY amount_vnd`,
  ).all<CreditPackage>();
  return c.json({
    configured: paymentConfig(c.env) !== null,
    packages: results,
    orders: await listOrders(c.env, c.get('user').id),
  });
});

paymentRoutes.post('/orders', async (c) => {
  const { packageId } = await readJson(c);
  const userId = c.get('user').id;
  await rateLimit(c.env.DB, `order:${userId}`, 20, 3600);
  return c.json({ order: await createOrder(c.env, userId, packageId) }, 201);
});

paymentRoutes.get('/orders/:id', async (c) =>
  c.json({ order: await getOrder(c.env, c.get('user').id, c.req.param('id')) }),
);

paymentRoutes.post('/orders/:id/claim', async (c) =>
  c.json({ order: await claimOrder(c.env, c.get('user').id, c.req.param('id')) }),
);

// Called by SePay, not by browsers. There is no session: the signature is the proof.
export const webhookRoutes = new Hono<AppContext>();

webhookRoutes.post('/sepay', async (c) => {
  const config = webhookConfig(c.env);
  if (!config) throw new ApiError(503, 'not_configured', 'Automatic payments are switched off.');
  const raw = await c.req.text();
  const signed = await verifySignature(
    config.secret,
    raw,
    c.req.header('x-sepay-signature') ?? '',
    c.req.header('x-sepay-timestamp') ?? '',
    now(),
  );
  if (!signed) throw new ApiError(401, 'bad_signature', 'Signature check failed.');

  const tx = parseTransaction(raw);
  if (!tx) throw new ApiError(400, 'invalid_payload', 'The transaction data is not readable.');
  // Outgoing money and other accounts are acknowledged and ignored.
  if (tx.incoming && tx.amount > 0 && tx.accounts.includes(config.account)) {
    await applyTransfer(c.env.DB, tx);
  }
  return c.json({ success: true });
});
