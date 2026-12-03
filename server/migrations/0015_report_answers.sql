-- "My answer should have counted" (#102): a member reports a Short answer or
-- Fill in the blank question with the answer they typed, so a Moderator can
-- add it to the accepted answers. The report is the only place a typed answer
-- is kept: results and ranked runs store whether it was right, never the text.
-- question_reports is rebuilt for the new reason; no table refers to it.
CREATE TABLE question_reports_v2 (
  id TEXT PRIMARY KEY NOT NULL,
  question_id TEXT NOT NULL REFERENCES questions (id) ON DELETE CASCADE,
  member_id TEXT,
  reason TEXT NOT NULL CHECK (reason IN ('wrong_answer', 'unclear', 'typo', 'outdated', 'answer_should_count', 'other')),
  note TEXT NOT NULL CHECK (length(note) <= 500),
  answer TEXT NOT NULL DEFAULT '' CHECK (length(answer) <= 200 AND (answer = '') = (reason <> 'answer_should_count')),
  status TEXT NOT NULL CHECK (status IN ('open', 'resolved', 'dismissed')),
  resolution_note TEXT NOT NULL CHECK (length(resolution_note) <= 500),
  resolved_by TEXT,
  resolved_at TEXT,
  version INTEGER NOT NULL CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

INSERT INTO question_reports_v2 (id, question_id, member_id, reason, note, answer, status, resolution_note, resolved_by, resolved_at, version, created_at, updated_at)
  SELECT id, question_id, member_id, reason, note, '', status, resolution_note, resolved_by, resolved_at, version, created_at, updated_at FROM question_reports;

DROP TABLE question_reports;
ALTER TABLE question_reports_v2 RENAME TO question_reports;

-- A member has at most one open report per question.
CREATE UNIQUE INDEX question_reports_open ON question_reports (question_id, member_id) WHERE status = 'open';
-- The Moderators' list pages by status, oldest first, the ID breaking ties (API-8).
CREATE INDEX question_reports_status_created ON question_reports (status, created_at, id);
CREATE INDEX question_reports_member ON question_reports (member_id);
