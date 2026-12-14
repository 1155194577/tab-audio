CREATE TABLE media_objects (
  id TEXT PRIMARY KEY NOT NULL,
  subject TEXT NOT NULL,
  project_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('media', 'raw_video', 'project')),
  size INTEGER NOT NULL CHECK (size >= 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'ready')),
  upload_id TEXT,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  UNIQUE (subject, project_id, media_id)
);

CREATE INDEX media_objects_expiry ON media_objects (kind, created_at);

CREATE TABLE media_shares (
  room_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  project_id TEXT NOT NULL,
  media_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, subject, project_id, media_id)
);

CREATE INDEX media_shares_owner ON media_shares (subject, project_id, media_id);
