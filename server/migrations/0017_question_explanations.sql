-- #106: an optional explanation, Markdown stored exactly as written (SEC-12) and shown after the answer is checked,
-- and an optional http: or https: source link (SEC-13). Empty for none.
ALTER TABLE questions ADD COLUMN explanation TEXT NOT NULL DEFAULT '' CHECK (length(explanation) <= 1000);
ALTER TABLE questions ADD COLUMN source_url TEXT NOT NULL DEFAULT '' CHECK (length(source_url) <= 500);
