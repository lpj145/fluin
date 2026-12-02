-- Each project is stored as one JSON document (the same shape the web app uses and exports).
-- `revision` increases by one on every write and is used for optimistic concurrency.
CREATE TABLE projects (
    id         TEXT PRIMARY KEY NOT NULL,
    name       TEXT NOT NULL,
    revision   INTEGER NOT NULL,
    data       TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX projects_updated_at ON projects (updated_at DESC);
