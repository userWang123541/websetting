CREATE TABLE IF NOT EXISTS codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE TABLE IF NOT EXISTS activations (
  code_id TEXT NOT NULL REFERENCES codes(id),
  device_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (code_id, device_id)
);
