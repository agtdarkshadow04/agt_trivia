-- The Daily Challenge (#110): the same questions for everyone each UTC day,
-- worked out from the date and a key in app_secrets, so drawing writes
-- nothing. Members get one attempt a day, which counts from its first
-- answer; visitors play without anything being stored.

-- Whether the Daily Challenge draws from a category's approved questions;
-- every category is included until the Admin leaves it out.
ALTER TABLE categories ADD COLUMN daily INTEGER NOT NULL DEFAULT 1 CHECK (daily IN (0, 1));

-- A member's attempt on one UTC day (`day` is YYYY-MM-DD). It is created with
-- the member's first answer and holds that day's questions from then on.
CREATE TABLE daily_attempts (
  id TEXT PRIMARY KEY NOT NULL,
  member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  question_count INTEGER NOT NULL CHECK (question_count >= 1),
  correct_count INTEGER NOT NULL DEFAULT 0 CHECK (correct_count >= 0),
  -- The questions that counted: all of them, less those unapproved or deleted before the member answered them.
  counted_count INTEGER NOT NULL DEFAULT 0 CHECK (counted_count >= 0 AND correct_count <= counted_count),
  finished_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (member_id, day)
) STRICT;

CREATE INDEX daily_attempts_day ON daily_attempts (day);

-- The questions of an attempt in the day's order, and whether each answer was
-- right. Never the answer itself.
CREATE TABLE daily_answers (
  attempt_id TEXT NOT NULL REFERENCES daily_attempts (id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 0),
  question_id TEXT REFERENCES questions (id) ON DELETE SET NULL,
  -- pending: not answered yet; answered; left_out: unapproved or deleted before it was answered.
  status TEXT NOT NULL CHECK (status IN ('pending', 'answered', 'left_out')),
  correct INTEGER NOT NULL DEFAULT 0 CHECK (correct IN (0, 1)),
  answered_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (attempt_id, position)
) STRICT;

CREATE INDEX daily_answers_question ON daily_answers (question_id);
