-- Members who finished a meal round without proposing a menu.
CREATE TABLE meal_skips (
  meeting_id INTEGER NOT NULL REFERENCES meal_decisions(meeting_id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (meeting_id, user_id)
);
