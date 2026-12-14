CREATE TABLE tickets (
  id TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('issue', 'feature')),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  page TEXT NOT NULL CHECK (page IN ('/app', '/video', '/video/editor')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'triaged', 'in_progress', 'done', 'wontfix')),
  contact TEXT,
  screenshot_key TEXT,
  github_repo TEXT,
  github_number INTEGER,
  github_url TEXT,
  github_checked_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX tickets_owner_created ON tickets (owner, created_at DESC, id DESC);
