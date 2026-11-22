-- Nueva migracion pendiente: no modifica usuarios, claves ni sesiones.
CREATE TABLE media (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id),
  object_key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK(size > 0),
  part_size INTEGER NOT NULL,
  upload_id TEXT,
  state TEXT NOT NULL CHECK(state IN ('initiating','uploading','busy','ready','aborted','deleted','failed')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX media_owner ON media(owner_id, created_at);
CREATE INDEX media_cleanup ON media(state, updated_at);
CREATE TABLE media_parts (
  media_id TEXT NOT NULL REFERENCES media(id),
  part_number INTEGER NOT NULL,
  etag TEXT NOT NULL,
  size INTEGER NOT NULL,
  PRIMARY KEY(media_id, part_number)
);
CREATE TABLE media_operations (
  month TEXT PRIMARY KEY,
  class_a INTEGER NOT NULL DEFAULT 0,
  class_b INTEGER NOT NULL DEFAULT 0
);
