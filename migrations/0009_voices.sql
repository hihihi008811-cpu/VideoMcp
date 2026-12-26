-- Phase 5: voice library and voice generator. The library starts empty: voices are
-- added only by syncing a provider's own list from the admin page.

ALTER TABLE voice_providers ADD COLUMN synced_at INTEGER;

-- The credit_rates operation that prices this model.
ALTER TABLE voice_models ADD COLUMN rate_operation TEXT NOT NULL DEFAULT 'tts_hd';
ALTER TABLE voice_models ADD COLUMN license_note TEXT NOT NULL DEFAULT '';
-- What the engine needs: speed and pitch ranges, or the model files for device voices.
ALTER TABLE voice_models ADD COLUMN engine_json TEXT NOT NULL DEFAULT '{}';

-- Lower case without accents, for search.
ALTER TABLE voice_profiles ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
-- Library order: Vietnamese first, then English, then the rest.
ALTER TABLE voice_profiles ADD COLUMN sort_key TEXT NOT NULL DEFAULT '';
CREATE INDEX voice_profiles_order ON voice_profiles(available, sort_key);
CREATE INDEX voice_profiles_language ON voice_profiles(available, language, sort_key);

-- Counts for the filter lists, rebuilt after a sync or an enable change.
CREATE TABLE voice_facets (
  provider_id TEXT NOT NULL,
  language TEXT NOT NULL,
  gender TEXT NOT NULL,
  accent TEXT NOT NULL,
  voices INTEGER NOT NULL,
  PRIMARY KEY (provider_id, language, gender, accent)
);

-- One sample per server voice, generated once and reused for everyone.
CREATE TABLE voice_previews (
  voice_id TEXT PRIMARY KEY REFERENCES voice_profiles(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,
  audio_base64 TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

-- Delivery buffer for paid audio, so a dropped connection does not lose it. It is not
-- storage: rows are removed after voice_clip_ttl_seconds.
CREATE TABLE voice_clips (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- No foreign key: a catalog change must never lose paid audio.
  voice_id TEXT NOT NULL,
  voice_name TEXT NOT NULL,
  reservation_id TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL,
  characters INTEGER NOT NULL,
  credits INTEGER NOT NULL,
  content_type TEXT NOT NULL,
  audio_base64 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  UNIQUE (user_id, idempotency_key)
);
CREATE INDEX voice_clips_expiry ON voice_clips(expires_at);

INSERT INTO app_settings (key, value) VALUES
  ('voice_clip_ttl_seconds', 3600),
  ('voice_max_characters', 2000);

-- Claude may spend Credits on voices only after the person turns this on.
ALTER TABLE users ADD COLUMN mcp_can_spend INTEGER NOT NULL DEFAULT 0
  CHECK (mcp_can_spend IN (0, 1));

-- Device voices run on the person's own phone, so they cost nothing.
INSERT INTO credit_rates (operation, label, credits, unit, position, daily_allowed)
VALUES ('tts_device', 'Voice made on your device', 0, '1000_chars', 13, 1);
UPDATE credit_rates SET label = 'Voice, open-source model on a server (not offered yet)'
WHERE operation = 'tts';

INSERT INTO voice_providers (id, name, kind, license_name, license_url, commercial_use, enabled,
  created_at) VALUES
  ('piper', 'Piper (runs on your device)', 'self_hosted', 'Per model',
   'https://huggingface.co/rhasspy/piper-voices', 'unreviewed', 1, 0),
  ('google', 'Google Cloud Text-to-Speech', 'api', 'Google Cloud terms',
   'https://cloud.google.com/terms/service-terms', 'allowed', 1, 0),
  ('fpt', 'FPT.AI', 'api', 'FPT.AI terms', 'https://fpt.ai', 'unreviewed', 1, 0);
