-- Ranked seasons and the Hall of Fame (#111). The Admin defines seasons
-- that never overlap; a ranked run counts towards the season in which it
-- ended, and runs that end between seasons towards that off-season. When a
-- season ends, its final top `ranked.hallOfFameSize` is kept for good.

CREATE TABLE ranked_seasons (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  -- [starts_at, ends_at): ISO 8601 UTC.
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
  -- When its Hall of Fame was kept; null until the season has ended and the server got to it.
  finalized_at TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX ranked_seasons_starts ON ranked_seasons (starts_at);

-- A finished season's final standings, best first. A member deleted later
-- leaves the Hall; one who stops appearing publicly is hidden, and their
-- place stays empty.
CREATE TABLE ranked_hall_of_fame (
  season_id TEXT NOT NULL REFERENCES ranked_seasons (id) ON DELETE CASCADE,
  place INTEGER NOT NULL CHECK (place >= 1),
  member_id TEXT NOT NULL REFERENCES members (id) ON DELETE CASCADE,
  rating INTEGER NOT NULL,
  runs INTEGER NOT NULL CHECK (runs >= 1),
  accuracy INTEGER NOT NULL CHECK (accuracy BETWEEN 0 AND 100),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (season_id, place),
  UNIQUE (season_id, member_id)
) STRICT;

CREATE INDEX ranked_hall_of_fame_member ON ranked_hall_of_fame (member_id);
