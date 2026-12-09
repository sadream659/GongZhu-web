CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 0,
  updated INTEGER NOT NULL,
  state TEXT NOT NULL
);
CREATE INDEX rooms_updated ON rooms(updated);
