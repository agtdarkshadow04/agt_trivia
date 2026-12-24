-- An optional image on a question of any type (#108), with its alt text: both
-- set, or neither. The image belongs to the question alone; deleting the
-- question deletes it.
ALTER TABLE questions ADD COLUMN image_id TEXT REFERENCES images (id) ON DELETE RESTRICT;
ALTER TABLE questions ADD COLUMN image_alt TEXT NOT NULL DEFAULT '' CHECK (length(image_alt) <= 300);

CREATE UNIQUE INDEX questions_image ON questions (image_id) WHERE image_id IS NOT NULL;
