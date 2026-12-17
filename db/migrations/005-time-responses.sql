CREATE TABLE time_responses (
  team_id INTEGER NOT NULL,
  meeting_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  responded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  PRIMARY KEY (meeting_id, user_id),
  FOREIGN KEY (team_id, meeting_id) REFERENCES meetings(team_id, id),
  FOREIGN KEY (team_id, user_id) REFERENCES team_members(team_id, user_id)
);

INSERT OR IGNORE INTO time_responses (team_id, meeting_id, user_id)
SELECT DISTINCT team_id, meeting_id, user_id FROM availability;
