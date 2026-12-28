-- Phase 6: uploaded videos, their transcripts and key frames, and extra storage.
-- Files live in R2; these rows say whose they are and when they are deleted.

ALTER TABLE assets ADD COLUMN upload_id TEXT;
-- Bytes of the files made from this one (key frames). Counted against storage.
ALTER TABLE assets ADD COLUMN extra_bytes INTEGER NOT NULL DEFAULT 0 CHECK (extra_bytes >= 0);
CREATE INDEX assets_expiry ON assets(expires_at);

CREATE TABLE upload_parts (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number >= 1),
  etag TEXT NOT NULL,
  PRIMARY KEY (asset_id, part_number)
);

-- One transcript per video. attempt goes up after a refund, so each try has its
-- own Credit reservation.
CREATE TABLE transcripts (
  asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('running', 'done', 'failed')),
  attempt INTEGER NOT NULL DEFAULT 1,
  reservation_id TEXT,
  total_ms INTEGER NOT NULL,
  part_count INTEGER NOT NULL,
  language TEXT,
  updated_at INTEGER NOT NULL
);
CREATE INDEX transcripts_running ON transcripts(status, updated_at);

CREATE TABLE transcript_parts (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  start_ms INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  segments_json TEXT NOT NULL,
  PRIMARY KEY (asset_id, idx)
);

-- Key frames are taken on the person's own device, so they cost no Credits. The
-- 'keyframes' price stays for extraction on a render server.
CREATE TABLE media_frames (
  asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  at_ms INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  PRIMARY KEY (asset_id, idx)
);

-- Sound sent to speech-to-text per person per UTC day, the day Cloudflare counts.
CREATE TABLE transcribe_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  ms INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- Extra storage, paid with Purchased Credits. Change prices here; no redeploy.
CREATE TABLE storage_plans (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  bytes INTEGER NOT NULL CHECK (bytes > 0),
  credits INTEGER NOT NULL CHECK (credits > 0),
  days INTEGER NOT NULL CHECK (days > 0),
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
INSERT INTO storage_plans (id, label, bytes, credits, days, position) VALUES
  ('plus1', '1 GB more for 30 days', 1000000000, 150, 30, 1),
  ('plus3', '3 GB more for 30 days', 3000000000, 400, 30, 2);

CREATE TABLE storage_purchases (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  plan_id TEXT NOT NULL REFERENCES storage_plans(id),
  bytes INTEGER NOT NULL,
  credits INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX storage_purchases_user ON storage_purchases(user_id, expires_at);

-- storage_total_bytes stays under R2's free 10 GB. Raising it can cost money.
INSERT INTO app_settings (key, value) VALUES
  ('media_retention_days', 7),
  ('storage_free_bytes', 1000000000),
  ('storage_total_bytes', 9000000000),
  ('storage_addons_enabled', 0),
  ('transcribe_user_daily_seconds', 2700);
