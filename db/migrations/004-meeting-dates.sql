ALTER TABLE meetings ADD COLUMN kind TEXT
  CHECK (kind IN ('TEAM_MEETING', 'CASUAL', 'REGULAR', 'OTHER'));
ALTER TABLE meetings ADD COLUMN date_mode TEXT NOT NULL DEFAULT 'RANGE'
  CHECK (date_mode IN ('RANGE', 'PICK'));

CREATE TABLE meeting_dates (
  meeting_id INTEGER NOT NULL REFERENCES meetings(id),
  meeting_date TEXT NOT NULL,
  PRIMARY KEY (meeting_id, meeting_date)
);
