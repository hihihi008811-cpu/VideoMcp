-- Phase 2: configurable prices, reservation details and the daily-credit settings.
-- To change a price or the daily allowance, edit these rows; no redeploy is needed.

CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value INTEGER NOT NULL CHECK (value >= 0)
);
INSERT INTO app_settings (key, value) VALUES ('daily_credits', 100);

CREATE TABLE credit_rates (
  operation TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  credits INTEGER NOT NULL CHECK (credits >= 0),
  -- 'minute' is charged per second of length, '1000_chars' per character.
  unit TEXT NOT NULL CHECK (unit IN ('job', 'minute', '1000_chars')),
  position INTEGER NOT NULL
);
INSERT INTO credit_rates (operation, label, credits, unit, position) VALUES
  ('metadata', 'Video metadata', 0, 'job', 1),
  ('existing_transcript', 'Existing transcript', 0, 'job', 2),
  ('keyframes', 'Keyframe extraction', 2, 'job', 3),
  ('transcription', 'Transcription', 2, 'minute', 4),
  ('tts', 'Voice generation', 5, '1000_chars', 5),
  ('subtitles', 'Subtitle generation', 1, 'minute', 6),
  ('cut', 'Cut', 1, 'job', 7),
  ('merge', 'Merge', 2, 'job', 8),
  ('render_720p', '720p rendering', 2, 'minute', 9),
  ('render_1080p', '1080p rendering', 4, 'minute', 10);

ALTER TABLE credit_reservations ADD COLUMN operation TEXT NOT NULL DEFAULT '';
ALTER TABLE credit_reservations ADD COLUMN source TEXT NOT NULL DEFAULT 'web'
  CHECK (source IN ('web', 'mcp', 'system'));
CREATE INDEX credit_reservations_day ON credit_reservations(user_id, daily_date);

-- Keyed hash of a deleted account's email, kept briefly so that deleting and
-- registering again cannot refill the same day's Credits.
CREATE TABLE retired_identities (
  email_hash TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
