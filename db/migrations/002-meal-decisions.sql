CREATE TABLE meal_decisions (
  meeting_id INTEGER PRIMARY KEY REFERENCES meetings(id),
  state TEXT NOT NULL DEFAULT 'COLLECTING'
    CHECK (state IN ('COLLECTING', 'CLOSED', 'VOTING', 'FINALIZED'))
);

CREATE TABLE meal_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  meeting_id INTEGER NOT NULL REFERENCES meal_decisions(meeting_id),
  submitted_by INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  UNIQUE (meeting_id, id)
);

CREATE TABLE meal_votes (
  meeting_id INTEGER NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  candidate_id INTEGER NOT NULL,
  PRIMARY KEY (meeting_id, user_id),
  FOREIGN KEY (meeting_id, candidate_id) REFERENCES meal_candidates(meeting_id, id)
);

CREATE INDEX meal_votes_by_candidate ON meal_votes(meeting_id, candidate_id);

CREATE TABLE meal_results (
  meeting_id INTEGER PRIMARY KEY,
  candidate_id INTEGER NOT NULL,
  finalized_by INTEGER NOT NULL REFERENCES users(id),
  method TEXT NOT NULL CHECK (method IN ('VOTE', 'RANDOM')),
  finalized_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (meeting_id, candidate_id) REFERENCES meal_candidates(meeting_id, id)
);

INSERT INTO meal_decisions (meeting_id) SELECT id FROM meetings;
