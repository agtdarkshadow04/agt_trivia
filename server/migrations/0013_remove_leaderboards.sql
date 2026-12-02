-- The per-category leaderboards (#49) were removed in 3.0.0 (#96): the ranked
-- board (#66) replaces them. Their dashboard settings go with them. The
-- members' leaderboard_opt_in stays: it decides who appears on the ranked
-- board. Results keep their attempt_id, which still saves each attempt once.
DELETE FROM settings WHERE key IN ('leaderboards.enabled', 'leaderboards.size');
