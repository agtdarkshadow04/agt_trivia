-- Question types (#100). Every question has a type, multiple choice for the
-- questions written before 3.0.0. A Numeric question keeps its answer,
-- tolerance and unit on the question; every other type keeps its content in
-- question_choices.
ALTER TABLE questions ADD COLUMN type TEXT NOT NULL DEFAULT 'choice'
  CHECK (type IN ('choice', 'true_false', 'numeric', 'short_answer', 'fill_blank', 'ordering', 'matching'));
ALTER TABLE questions ADD COLUMN numeric_answer REAL;
ALTER TABLE questions ADD COLUMN numeric_tolerance REAL CHECK (numeric_tolerance IS NULL OR numeric_tolerance >= 0);
ALTER TABLE questions ADD COLUMN numeric_unit TEXT CHECK (numeric_unit IS NULL OR length(numeric_unit) <= 20);

-- question_choices is rebuilt for the new types: up to 10 accepted answers or
-- 6 items per side, and a side and pair key for Matching. The `main` side holds
-- answer choices, accepted answers, items in the right order, or a Matching
-- question's left-hand items; the `match` side its right-hand items. Both
-- sides of a pair share its pair_key. No table refers to question_choices.
CREATE TABLE question_choices_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  question_id TEXT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  side TEXT NOT NULL DEFAULT 'main' CHECK (side IN ('main', 'match')),
  position INTEGER NOT NULL CHECK (position BETWEEN 0 AND 9),
  text TEXT NOT NULL CHECK (length(text) BETWEEN 1 AND 200),
  is_correct INTEGER NOT NULL CHECK (is_correct IN (0, 1)),
  pair_key INTEGER CHECK (pair_key IS NULL OR pair_key BETWEEN 0 AND 9),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

INSERT INTO question_choices_v2 (id, question_id, side, position, text, is_correct, pair_key, created_at, updated_at)
  SELECT id, question_id, 'main', position, text, is_correct, NULL, created_at, updated_at FROM question_choices;

DROP TABLE question_choices;
ALTER TABLE question_choices_v2 RENAME TO question_choices;

CREATE UNIQUE INDEX question_choices_position ON question_choices (question_id, side, position);
CREATE UNIQUE INDEX question_choices_text ON question_choices (question_id, side, text COLLATE NOCASE);
