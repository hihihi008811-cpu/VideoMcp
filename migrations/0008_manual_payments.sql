-- Phase 5: an admin checks the money and approves or rejects each top-up. An automatic
-- SePay webhook can later settle the same orders through the same code.

-- SQLite cannot change a CHECK constraint, so the table is rebuilt to add 'rejected'.
CREATE TABLE payment_orders_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  payment_code TEXT NOT NULL UNIQUE,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0),
  credits INTEGER NOT NULL CHECK (credits > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'rejected')),
  -- Set only by the automatic webhook. One bank transaction can pay for one order only.
  bank_transaction_id INTEGER UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER,
  -- When the buyer said they had transferred the money. It proves nothing.
  claimed_at INTEGER,
  -- The bank's transaction code, upper case without spaces. One transfer pays one order.
  bank_reference TEXT UNIQUE,
  received_vnd INTEGER,
  -- The payment_reviews row that decided the current status.
  review_id TEXT
);
INSERT INTO payment_orders_new (id, user_id, payment_code, amount_vnd, credits, status,
  bank_transaction_id, created_at, expires_at, paid_at)
SELECT id, user_id, payment_code, amount_vnd, credits, status,
  bank_transaction_id, created_at, expires_at, paid_at FROM payment_orders;
DROP TABLE payment_orders;
ALTER TABLE payment_orders_new RENAME TO payment_orders;
CREATE INDEX payment_orders_user ON payment_orders(user_id, created_at DESC);
CREATE INDEX payment_orders_queue ON payment_orders(status, claimed_at, created_at);

-- Every decision on a top-up. Rows are never changed or removed.
CREATE TABLE payment_reviews (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'rejected')),
  source TEXT NOT NULL CHECK (source IN ('admin', 'sepay')),
  admin_id TEXT REFERENCES users(id),
  received_vnd INTEGER,
  bank_reference TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  CHECK ((source = 'admin') = (admin_id IS NOT NULL))
);
CREATE INDEX payment_reviews_order ON payment_reviews(order_id);

CREATE TRIGGER payment_reviews_no_update BEFORE UPDATE ON payment_reviews
BEGIN SELECT RAISE(ABORT, 'payment_reviews is append only'); END;

CREATE TRIGGER payment_reviews_no_delete BEFORE DELETE ON payment_reviews
BEGIN SELECT RAISE(ABORT, 'payment_reviews is append only'); END;
