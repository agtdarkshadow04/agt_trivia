-- Uploaded images (#107, DATA-9): the files live under storage.uploadsDir as
-- <id>.<ext>; this table has what was detected from their contents. An image
-- belongs to one thing at a time; it is deleted with its file when that thing
-- lets it go.
CREATE TABLE images (
  id TEXT PRIMARY KEY NOT NULL,
  file_name TEXT NOT NULL UNIQUE CHECK (file_name = id || '.png' OR file_name = id || '.jpg' OR file_name = id || '.webp' OR file_name = id || '.gif'),
  mime_type TEXT NOT NULL CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/gif')),
  size_bytes INTEGER NOT NULL CHECK (size_bytes BETWEEN 1 AND 10485760),
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

-- A category's cover image and its alt text (#107): both set, or neither.
ALTER TABLE categories ADD COLUMN cover_image_id TEXT REFERENCES images (id) ON DELETE RESTRICT;
ALTER TABLE categories ADD COLUMN cover_alt TEXT NOT NULL DEFAULT '' CHECK (length(cover_alt) <= 300);

CREATE UNIQUE INDEX categories_cover_image ON categories (cover_image_id) WHERE cover_image_id IS NOT NULL;
