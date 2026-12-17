-- Posts belong to a team instead of a meeting. Existing posts and comments are kept.
CREATE TABLE team_posts (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (team_id, id),
  FOREIGN KEY (team_id, author_id) REFERENCES team_members(team_id, user_id)
);

CREATE TABLE team_comments (
  id INTEGER PRIMARY KEY,
  team_id INTEGER NOT NULL,
  post_id INTEGER NOT NULL,
  author_id INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (team_id, post_id) REFERENCES team_posts(team_id, id) ON DELETE CASCADE,
  FOREIGN KEY (team_id, author_id) REFERENCES team_members(team_id, user_id)
);

INSERT INTO team_posts (id, team_id, author_id, title, body, created_at, updated_at)
SELECT id, team_id, author_id, title, body, created_at, updated_at FROM posts;
INSERT INTO team_comments (id, team_id, post_id, author_id, body, created_at, updated_at)
SELECT id, team_id, post_id, author_id, body, created_at, updated_at FROM comments;

DROP TABLE comments;
DROP TABLE posts;
ALTER TABLE team_posts RENAME TO posts;
ALTER TABLE team_comments RENAME TO comments;
CREATE INDEX comments_by_post ON comments(team_id, post_id);
