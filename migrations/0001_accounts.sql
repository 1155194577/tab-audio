CREATE TABLE accounts (
  subject TEXT PRIMARY KEY NOT NULL,
  created_at TEXT NOT NULL,
  cycle INTEGER NOT NULL DEFAULT 0 CHECK (cycle >= 0),
  used INTEGER NOT NULL DEFAULT 0 CHECK (used >= 0),
  plan TEXT NOT NULL DEFAULT 'Free' CHECK (plan IN ('Free', 'Pro')),
  stripe_customer TEXT UNIQUE
);
