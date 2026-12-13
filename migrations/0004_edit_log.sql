CREATE TABLE edit_log (
  sequence INTEGER PRIMARY KEY,
  owner TEXT NOT NULL,
  event_id TEXT NOT NULL,
  surface TEXT NOT NULL,
  kind TEXT NOT NULL,
  flow_id TEXT NOT NULL,
  context_id TEXT,
  occurred_at TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE (owner, event_id)
);

CREATE INDEX edit_log_owner_sequence ON edit_log (owner, sequence);
