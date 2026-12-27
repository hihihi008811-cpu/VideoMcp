-- Gemini voices: they act the emotion tags instead of imitating them.
INSERT INTO voice_providers (id, name, kind, license_name, license_url, commercial_use, enabled,
  created_at) VALUES
  ('gemini', 'Gemini', 'api', 'Gemini API terms', 'https://ai.google.dev/gemini-api/terms',
   'allowed', 1, 0);
