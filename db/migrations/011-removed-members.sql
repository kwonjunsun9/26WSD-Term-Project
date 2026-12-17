-- The time when the leader removed the member, or NULL for a current member.
-- The row stays, because the posts, meetings and answers of that member refer to it.
ALTER TABLE team_members ADD COLUMN removed_at TEXT;
