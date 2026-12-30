-- Goals can have a name; the latest version's name is shown.
ALTER TABLE time_goals ADD COLUMN name TEXT NOT NULL DEFAULT '';

-- Day a goal version was closed; NULL while it is active. Closed goals keep their history.
ALTER TABLE time_goals ADD COLUMN closed_on TEXT;
