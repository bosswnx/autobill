// Imported separately by db.ts. The request payload never enters the sync log.
export const APPROVAL_SCHEMA = `
CREATE TABLE IF NOT EXISTS assistant_requests (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  book_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  device_name TEXT NOT NULL,
  base_seq INTEGER NOT NULL,
  reason TEXT NOT NULL,
  actions TEXT NOT NULL,
  preview TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'stale')),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  reviewer_id TEXT,
  FOREIGN KEY (space_id, device_id) REFERENCES devices(space_id, device_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS assistant_requests_inbox ON assistant_requests(space_id, status, created_at);
CREATE INDEX IF NOT EXISTS assistant_requests_device ON assistant_requests(space_id, device_id);

CREATE TRIGGER IF NOT EXISTS assistant_forget_requests
AFTER UPDATE OF token_hash, scope ON devices
WHEN NEW.token_hash <> OLD.token_hash OR NEW.scope <> OLD.scope
BEGIN
  DELETE FROM assistant_requests WHERE space_id = OLD.space_id AND device_id = OLD.device_id;
END;
`
