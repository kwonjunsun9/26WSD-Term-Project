-- The members chosen for a meeting. A meeting without rows is for the whole team, also for later members.
CREATE TABLE meeting_participants (
  team_id INTEGER NOT NULL,
  meeting_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL,
  PRIMARY KEY (meeting_id, user_id),
  FOREIGN KEY (team_id, meeting_id) REFERENCES meetings(team_id, id),
  FOREIGN KEY (team_id, user_id) REFERENCES team_members(team_id, user_id)
);
