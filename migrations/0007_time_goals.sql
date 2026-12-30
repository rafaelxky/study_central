-- Each row is one version of a goal, valid from from_date until the next version,
-- so changing a goal does not rewrite the results of past periods.
CREATE TABLE IF NOT EXISTS time_goals (
    goal_id TEXT NOT NULL,
    from_date TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    topic_id TEXT REFERENCES time_topics(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    minutes INTEGER NOT NULL,
    PRIMARY KEY (goal_id, from_date)
);

CREATE INDEX IF NOT EXISTS time_goals_user ON time_goals(user_id);
