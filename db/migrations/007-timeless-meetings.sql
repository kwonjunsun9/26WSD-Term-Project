-- A timeless meeting only compares dates. Each date is stored as its first 30-minute slot.
ALTER TABLE meetings ADD COLUMN timeless INTEGER NOT NULL DEFAULT 0 CHECK (timeless IN (0, 1));
