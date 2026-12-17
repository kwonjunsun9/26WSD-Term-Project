ALTER TABLE meetings ADD COLUMN state TEXT NOT NULL DEFAULT 'RECRUITING'
  CHECK (state IN ('RECRUITING', 'CLOSED', 'CONFIRMED', 'CANCELED'));
ALTER TABLE meetings ADD COLUMN date_start TEXT;
ALTER TABLE meetings ADD COLUMN date_end TEXT;
ALTER TABLE meetings ADD COLUMN day_start_min INTEGER NOT NULL DEFAULT 540;
ALTER TABLE meetings ADD COLUMN day_end_min INTEGER NOT NULL DEFAULT 1080;
ALTER TABLE meetings ADD COLUMN duration_min INTEGER NOT NULL DEFAULT 60;
ALTER TABLE meetings ADD COLUMN deadline_at TEXT;
ALTER TABLE meetings ADD COLUMN canceled_at TEXT;

UPDATE meetings
SET date_start = date('now', '+9 hours', '+2 days'),
    date_end = date('now', '+9 hours', '+2 days'),
    deadline_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+1 day');

CREATE UNIQUE INDEX meetings_by_team_id ON meetings(team_id, id);

CREATE TABLE availability (
  team_id INTEGER NOT NULL,
  meeting_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  slot_start TEXT NOT NULL,
  PRIMARY KEY (meeting_id, user_id, slot_start),
  FOREIGN KEY (team_id, meeting_id) REFERENCES meetings(team_id, id),
  FOREIGN KEY (team_id, user_id) REFERENCES team_members(team_id, user_id)
);

CREATE TABLE time_results (
  team_id INTEGER NOT NULL,
  meeting_id INTEGER PRIMARY KEY,
  start_at TEXT NOT NULL,
  finalized_by INTEGER NOT NULL,
  finalized_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (team_id, meeting_id) REFERENCES meetings(team_id, id),
  FOREIGN KEY (team_id, finalized_by) REFERENCES team_members(team_id, user_id)
);

CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL,
  meeting_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (team_id, meeting_id, id),
  FOREIGN KEY (team_id, meeting_id) REFERENCES meetings(team_id, id),
  FOREIGN KEY (team_id, author_id) REFERENCES team_members(team_id, user_id)
);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL,
  meeting_id INTEGER NOT NULL,
  post_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (team_id, meeting_id, post_id) REFERENCES posts(team_id, meeting_id, id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, author_id) REFERENCES team_members(team_id, user_id)
);

CREATE INDEX comments_by_post ON comments(team_id, meeting_id, post_id);
