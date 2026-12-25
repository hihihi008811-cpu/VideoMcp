-- Claude connection (OAuth tables come from 0004) and the VPS acquisition policy
-- (PROJECT_MANIFEST.md).
-- Heavy FFmpeg rendering stays off until an admin records an approval AND a render
-- server has been provisioned.

-- When the person first approved this connection; refresh rotation carries it over.
ALTER TABLE mcp_tokens ADD COLUMN granted_at INTEGER;

ALTER TABLE credit_rates ADD COLUMN needs_server INTEGER NOT NULL DEFAULT 0;
UPDATE credit_rates SET needs_server = 1
WHERE operation IN ('keyframes', 'cut', 'merge', 'render_720p', 'render_1080p');

INSERT INTO app_settings (key, value) VALUES
  ('rendering_enabled', 0),
  ('vps_monthly_cost_vnd', 1200000),
  ('vps_required_months', 4),
  ('vps_reserve_months', 3),
  ('vps_min_average_customers', 20),
  ('vps_min_month_customers', 15),
  ('vps_min_returning_percent', 30),
  ('vps_min_render_minutes', 100);

-- What people asked to render while there is no render server. One row per person,
-- Vietnam day and resolution, so repeating a request cannot inflate demand.
CREATE TABLE render_demand (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  resolution TEXT NOT NULL CHECK (resolution IN ('720p', '1080p')),
  minutes INTEGER NOT NULL CHECK (minutes BETWEEN 1 AND 60),
  source TEXT NOT NULL CHECK (source IN ('web', 'mcp')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, day, resolution)
);
CREATE INDEX render_demand_day ON render_demand(day);

-- Entered by the admin. month is a Vietnam calendar month, 'YYYY-MM'.
CREATE TABLE monthly_expenses (
  month TEXT PRIMARY KEY,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd >= 0),
  note TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL REFERENCES users(id),
  updated_at INTEGER NOT NULL
);

-- Cash set aside, as reported by the admin. The newest row counts.
CREATE TABLE cash_reserves (
  id TEXT PRIMARY KEY,
  amount_vnd INTEGER NOT NULL CHECK (amount_vnd >= 0),
  recorded_by TEXT NOT NULL REFERENCES users(id),
  recorded_at INTEGER NOT NULL
);

-- Manual decisions only, with the figures the admin saw. Nothing is ever purchased.
CREATE TABLE vps_decisions (
  id TEXT PRIMARY KEY,
  decision TEXT NOT NULL CHECK (decision IN ('approved', 'revoked')),
  admin_id TEXT NOT NULL REFERENCES users(id),
  note TEXT NOT NULL DEFAULT '',
  snapshot_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TRIGGER vps_decisions_no_update BEFORE UPDATE ON vps_decisions
BEGIN SELECT RAISE(ABORT, 'vps_decisions is append only'); END;

CREATE TRIGGER vps_decisions_no_delete BEFORE DELETE ON vps_decisions
BEGIN SELECT RAISE(ABORT, 'vps_decisions is append only'); END;

-- The database itself refuses to switch rendering on without a standing approval.
CREATE TRIGGER rendering_update_needs_approval BEFORE UPDATE ON app_settings
WHEN NEW.key = 'rendering_enabled' AND NEW.value <> 0
  AND COALESCE((SELECT decision FROM vps_decisions ORDER BY rowid DESC LIMIT 1), '') <> 'approved'
BEGIN SELECT RAISE(ABORT, 'rendering needs a recorded VPS approval'); END;

CREATE TRIGGER rendering_insert_needs_approval BEFORE INSERT ON app_settings
WHEN NEW.key = 'rendering_enabled' AND NEW.value <> 0
  AND COALESCE((SELECT decision FROM vps_decisions ORDER BY rowid DESC LIMIT 1), '') <> 'approved'
BEGIN SELECT RAISE(ABORT, 'rendering needs a recorded VPS approval'); END;

-- And refuses to hold Credits for server work while it is off.
CREATE TRIGGER server_reservations_need_rendering BEFORE INSERT ON credit_reservations
WHEN (SELECT needs_server FROM credit_rates WHERE operation = NEW.operation) = 1
  AND (SELECT value FROM app_settings WHERE key = 'rendering_enabled') <> 1
BEGIN SELECT RAISE(ABORT, 'rendering_disabled'); END;
