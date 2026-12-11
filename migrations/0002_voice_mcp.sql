CREATE TABLE mcp_keys (
  subject TEXT PRIMARY KEY REFERENCES accounts(subject),
  digest TEXT NOT NULL UNIQUE
);

CREATE TABLE voice_batches (
  id TEXT PRIMARY KEY NOT NULL,
  subject TEXT NOT NULL REFERENCES accounts(subject),
  created_at INTEGER NOT NULL
);
CREATE INDEX voice_batches_owner ON voice_batches(subject, created_at DESC);

CREATE TABLE voice_audio (
  id TEXT PRIMARY KEY NOT NULL,
  batch_id TEXT NOT NULL REFERENCES voice_batches(id),
  name TEXT NOT NULL,
  duration REAL NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'ready', 'failed'))
);
CREATE INDEX voice_audio_batch ON voice_audio(batch_id);

CREATE TABLE voice_downloads (
  id TEXT PRIMARY KEY NOT NULL,
  subject TEXT NOT NULL REFERENCES accounts(subject),
  expires_at INTEGER NOT NULL
);
