-- Phase 3: repriced Credits, abuse limits and SePay top-ups.

-- Prices follow docs/PRICING.md. daily_allowed = 0 means Purchased Credits only.
ALTER TABLE credit_rates ADD COLUMN daily_allowed INTEGER NOT NULL DEFAULT 1
  CHECK (daily_allowed IN (0, 1));
DELETE FROM credit_rates;
INSERT INTO credit_rates (operation, label, credits, unit, position, daily_allowed) VALUES
  ('metadata', 'Video details', 0, 'job', 1, 1),
  ('existing_transcript', 'Existing transcript', 0, 'job', 2, 1),
  ('keyframes', 'Scene and keyframe extraction', 2, 'minute', 3, 1),
  ('transcription', 'Transcription', 6, 'minute', 4, 1),
  ('tts', 'Voice, open-source model', 15, '1000_chars', 5, 1),
  ('tts_premium', 'Voice, commercial', 45, '1000_chars', 6, 0),
  ('tts_hd', 'Voice, commercial HD', 330, '1000_chars', 7, 0),
  ('subtitles', 'Subtitle file', 1, 'minute', 8, 1),
  ('cut', 'Fast cut, no re-encoding', 10, 'job', 9, 1),
  ('merge', 'Fast merge, no re-encoding', 15, 'job', 10, 1),
  ('render_720p', '720p rendering', 30, 'minute', 11, 1),
  ('render_1080p', '1080p rendering', 60, 'minute', 12, 1);

-- daily_free_budget: most Daily Credits all users together can spend in one day.
-- eligible_signups_per_ip: new accounts per network per 30 days that get Daily Credits.
INSERT INTO app_settings (key, value) VALUES
  ('daily_free_budget', 3000),
  ('eligible_signups_per_ip', 3);

ALTER TABLE users ADD COLUMN daily_eligible INTEGER NOT NULL DEFAULT 1
  CHECK (daily_eligible IN (0, 1));
-- Keyed hash, cleared after 30 days.
ALTER TABLE users ADD COLUMN signup_ip_hash TEXT;
CREATE INDEX users_signup_ip ON users(signup_ip_hash, created_at);
CREATE INDEX credit_reservations_pool ON credit_reservations(daily_date, status);

CREATE TABLE credit_packages (
  id TEXT PRIMARY KEY,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0),
  credits INTEGER NOT NULL CHECK (credits > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
INSERT INTO credit_packages (id, amount_vnd, credits) VALUES
  ('p10', 10000, 1000),
  ('p30', 30000, 3500),
  ('p70', 70000, 9000),
  ('p150', 150000, 21000);

-- Nothing has written to the earlier payment tables, so they can be replaced.
DROP TABLE payment_events;
DROP TABLE payment_orders;

CREATE TABLE payment_orders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  payment_code TEXT NOT NULL UNIQUE,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd > 0),
  credits INTEGER NOT NULL CHECK (credits > 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  -- One bank transaction can pay for one order only.
  bank_transaction_id INTEGER UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX payment_orders_user ON payment_orders(user_id, created_at DESC);

-- Every verified incoming transfer SePay reports, including ones that need a person.
CREATE TABLE bank_transactions (
  sepay_id INTEGER PRIMARY KEY,
  order_id TEXT,
  amount_vnd INTEGER NOT NULL,
  content TEXT NOT NULL,
  reference TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN
    ('credited', 'overpaid', 'no_order', 'wrong_amount', 'already_paid', 'account_closed')),
  received_at INTEGER NOT NULL
);
CREATE INDEX bank_transactions_outcome ON bank_transactions(outcome, received_at);
