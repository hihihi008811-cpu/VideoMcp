-- Voice registry. Intentionally empty: a voice is listed only after a configured
-- provider reports it and its license has been reviewed.

CREATE TABLE voice_providers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('self_hosted', 'api')),
  license_name TEXT,
  license_url TEXT,
  commercial_use TEXT NOT NULL DEFAULT 'unreviewed'
    CHECK (commercial_use IN ('allowed', 'restricted', 'forbidden', 'unreviewed')),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  config_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE voice_models (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL REFERENCES voice_providers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  version TEXT NOT NULL,
  license_name TEXT,
  license_url TEXT,
  commercial_use TEXT NOT NULL DEFAULT 'unreviewed'
    CHECK (commercial_use IN ('allowed', 'restricted', 'forbidden', 'unreviewed')),
  supports_speed INTEGER NOT NULL DEFAULT 0 CHECK (supports_speed IN (0, 1)),
  supports_pitch INTEGER NOT NULL DEFAULT 0 CHECK (supports_pitch IN (0, 1)),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  UNIQUE (provider_id, name, version)
);

CREATE TABLE voice_profiles (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES voice_models(id) ON DELETE CASCADE,
  external_voice_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  language TEXT NOT NULL,
  accent TEXT,
  gender TEXT NOT NULL DEFAULT 'unknown' CHECK (gender IN ('female', 'male', 'neutral', 'unknown')),
  age_style TEXT,
  styles_json TEXT NOT NULL DEFAULT '[]',
  sample_r2_key TEXT,
  consent_basis TEXT,
  available INTEGER NOT NULL DEFAULT 0 CHECK (available IN (0, 1)),
  last_checked_at INTEGER,
  -- The same underlying voice cannot be registered twice under another name.
  UNIQUE (model_id, external_voice_id)
);
CREATE INDEX voice_profiles_filter ON voice_profiles(available, language, gender, accent);

CREATE TABLE voice_favorites (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voice_id TEXT NOT NULL REFERENCES voice_profiles(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, voice_id)
);

CREATE TABLE voice_recent (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  voice_id TEXT NOT NULL REFERENCES voice_profiles(id) ON DELETE CASCADE,
  last_used_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, voice_id)
);
