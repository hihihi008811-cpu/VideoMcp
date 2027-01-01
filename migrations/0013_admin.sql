-- Admin tools: a record of what an admin did, and one-time password reset links.

CREATE TABLE admin_actions (
  id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL REFERENCES users(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  action TEXT NOT NULL CHECK (action IN ('suspend', 'restore', 'reset_link', 'reset_used', 'credits')),
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX admin_actions_time ON admin_actions(created_at DESC);

-- Only a hash of the link's token is kept. One link per person at a time.
CREATE TABLE password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL REFERENCES users(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
