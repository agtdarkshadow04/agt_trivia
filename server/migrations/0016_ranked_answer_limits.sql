-- #105: each ranked question's time limit, set when it is shown: the run's base seconds times its type's factor.
-- Questions shown before this migration had the run's base limit.
ALTER TABLE ranked_answers ADD COLUMN limit_ms INTEGER CHECK (limit_ms IS NULL OR limit_ms > 0);

UPDATE ranked_answers
SET limit_ms = (SELECT ranked_runs.seconds_per_question * 1000 FROM ranked_runs WHERE ranked_runs.id = ranked_answers.run_id)
WHERE served_at IS NOT NULL;
