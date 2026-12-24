-- The category a Moderator features on the home page (#109): at most one.
-- Without one, the home page features a different category each UTC day.
ALTER TABLE categories ADD COLUMN featured INTEGER NOT NULL DEFAULT 0 CHECK (featured IN (0, 1));

CREATE UNIQUE INDEX categories_featured ON categories (featured) WHERE featured = 1;
