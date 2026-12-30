-- Every course is also a topic for hours and goals. A topic that already has the course's
-- name becomes that course's topic. Deleting a course leaves its topic, hours, and goals.
ALTER TABLE time_topics ADD COLUMN course_id TEXT REFERENCES courses(id) ON DELETE SET NULL;

UPDATE time_topics SET course_id = (
    SELECT id FROM courses
    WHERE courses.user_id = time_topics.user_id AND time_topics.name = courses.name
    ORDER BY created_at, id LIMIT 1
) WHERE course_id IS NULL;

INSERT OR IGNORE INTO time_topics (id, user_id, name, course_id)
SELECT lower(hex(randomblob(32))), user_id, name, id FROM courses
WHERE id NOT IN (SELECT course_id FROM time_topics WHERE course_id IS NOT NULL);
