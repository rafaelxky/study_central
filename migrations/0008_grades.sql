-- grade is hundredths of a point out of 20 (1450 is 14.5). Only the course is expected;
-- grade and grade_date are NULL and name is empty until they are filled in.
CREATE TABLE IF NOT EXISTS grades (
    id TEXT PRIMARY KEY NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    grade INTEGER,
    grade_date TEXT
);

CREATE INDEX IF NOT EXISTS grades_user ON grades(user_id, grade_date);
