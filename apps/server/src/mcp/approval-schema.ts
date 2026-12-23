export const APPROVAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS assistant_reviews (
  id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES assistant_tokens(id) ON DELETE CASCADE,
  device_name TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  reason TEXT NOT NULL,
  actions TEXT NOT NULL,
  preview TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'stale')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS assistant_reviews_inbox ON assistant_reviews(status, created_at);
CREATE INDEX IF NOT EXISTS assistant_reviews_device ON assistant_reviews(device_id);
`
