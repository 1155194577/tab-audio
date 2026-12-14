CREATE TABLE qa_grants (
  digest TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE qa_sessions (
  digest TEXT PRIMARY KEY NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1))
);

CREATE TABLE qa_audit (
  id INTEGER PRIMARY KEY,
  event TEXT NOT NULL,
  occurred_at INTEGER NOT NULL DEFAULT (unixepoch())
);

CREATE TRIGGER qa_grant_issued AFTER INSERT ON qa_grants
BEGIN
  INSERT INTO qa_audit (event) VALUES ('grant_issued');
END;

CREATE TRIGGER qa_session_issued AFTER INSERT ON qa_sessions
BEGIN
  INSERT INTO qa_audit (event) VALUES ('session_issued');
END;

CREATE TRIGGER qa_session_revoked AFTER UPDATE OF revoked ON qa_sessions
WHEN OLD.revoked = 0 AND NEW.revoked = 1
BEGIN
  INSERT INTO qa_audit (event) VALUES ('session_revoked');
END;
