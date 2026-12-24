-- Credit and payment schema (logic arrives in phases 2 and 3). Credits are integers.

CREATE TABLE credit_wallets (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  daily_balance INTEGER NOT NULL DEFAULT 0 CHECK (daily_balance >= 0),
  -- Calendar date in Asia/Ho_Chi_Minh (YYYY-MM-DD) that daily_balance belongs to.
  daily_date TEXT NOT NULL,
  purchased_balance INTEGER NOT NULL DEFAULT 0 CHECK (purchased_balance >= 0),
  spending_limit_daily INTEGER CHECK (spending_limit_daily IS NULL OR spending_limit_daily >= 0),
  version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);

CREATE TABLE credit_reservations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  job_id TEXT,
  daily_amount INTEGER NOT NULL CHECK (daily_amount >= 0),
  purchased_amount INTEGER NOT NULL CHECK (purchased_amount >= 0),
  -- Daily credits are only refunded if this is still today's date.
  daily_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'captured', 'released')),
  idempotency_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  settled_at INTEGER,
  UNIQUE (user_id, idempotency_key)
);

CREATE TABLE credit_ledger (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  bucket TEXT NOT NULL CHECK (bucket IN ('daily', 'purchased')),
  amount INTEGER NOT NULL CHECK (amount <> 0),
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  entry_type TEXT NOT NULL CHECK (entry_type IN
    ('daily_reset', 'purchase', 'reserve', 'release', 'adjustment')),
  reference_type TEXT,
  reference_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL
);
CREATE INDEX credit_ledger_user ON credit_ledger(user_id, created_at DESC);

CREATE TRIGGER credit_ledger_no_update BEFORE UPDATE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT, 'credit_ledger is append-only');
END;

CREATE TRIGGER credit_ledger_no_delete BEFORE DELETE ON credit_ledger
BEGIN
  SELECT RAISE(ABORT, 'credit_ledger is append-only');
END;

CREATE TABLE payment_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  order_code INTEGER NOT NULL UNIQUE,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0),
  credits INTEGER NOT NULL CHECK (credits > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'paid', 'cancelled', 'expired', 'failed')),
  payment_link_id TEXT,
  checkout_url TEXT,
  qr_code TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX payment_orders_user ON payment_orders(user_id, created_at DESC);

CREATE TABLE payment_events (
  id TEXT PRIMARY KEY,
  order_code INTEGER NOT NULL,
  reference TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  received_at INTEGER NOT NULL,
  -- A repeated webhook delivery is rejected here.
  UNIQUE (order_code, reference)
);

CREATE TABLE usage_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  source TEXT NOT NULL CHECK (source IN ('web', 'mcp', 'system')),
  action TEXT NOT NULL,
  job_id TEXT,
  credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
  created_at INTEGER NOT NULL
);
CREATE INDEX usage_logs_user ON usage_logs(user_id, created_at DESC);
