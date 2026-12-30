const SESSION_SECONDS = 60 * 60 * 24 * 7;
const MAX_BODY_BYTES = 256 * 1024;
const MAX_UNIVERSITY_TOKEN_BYTES = 16 * 1024;
const PASSWORD_ITERATIONS = 50_000;
const MAX_GOAL_MINUTES = { total: 6_000_000, daily: 1_440, weekly: 10_080, monthly: 44_640 };
const MAX_TIMESTAMP = 253_402_300_799; // 9999-12-31T23:59:59Z

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function jsonResponse(value, status = 200, headers = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      ...headers,
    },
  });
}

function noContentResponse(headers = {}) {
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store", ...headers } });
}

function fail(status, message) {
  throw new ApiError(status, message);
}

async function readJson(request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    fail(400, "Request body must contain valid JSON.");
  }

  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_BODY_BYTES) {
    fail(413, "Request body is too large.");
  }

  if (!request.body) {
    fail(400, "Request body must contain valid JSON.");
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      fail(413, "Request body is too large.");
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      fail(400, "Request body must contain valid JSON.");
    }
    return value;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    fail(400, "Request body must contain valid JSON.");
  }
}

function database(env) {
  if (!env.DB) {
    fail(503, "Cloudflare D1 database binding is not configured.");
  }
  return env.DB;
}

function timestamp() {
  return Math.floor(Date.now() / 1000);
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function cookieToken(request) {
  const cookie = request.headers.get("cookie");
  if (!cookie) return null;
  for (const part of cookie.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name === "studyspace_session") {
      const value = valueParts.join("=");
      return value || null;
    }
  }
  return null;
}

function sessionCookie(token, request) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `studyspace_session=${token}; HttpOnly; SameSite=Lax; Path=/api; Max-Age=${SESSION_SECONDS}${secure}`;
}

function clearedSessionCookie(request) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `studyspace_session=; HttpOnly; SameSite=Lax; Path=/api; Max-Age=0${secure}`;
}

async function currentUser(request, db) {
  const token = cookieToken(request);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  return db.prepare(
    `SELECT users.id, users.username, users.email
     FROM sessions JOIN users ON users.id = sessions.user_id
     WHERE sessions.token_hash = ? AND sessions.expires_at > ?`,
  ).bind(tokenHash, timestamp()).first();
}

async function requireUser(request, db) {
  const user = await currentUser(request, db);
  if (!user) fail(401, "Log in to manage your workspace.");
  return user;
}

async function createSession(db, userId) {
  const token = randomToken();
  const expiresAt = timestamp() + SESSION_SECONDS;
  await db.prepare(
    "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
  ).bind(await sha256Hex(token), userId, expiresAt).run();
  return token;
}

function isColor(value) {
  return typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
}

function characterCount(value) {
  return Array.from(value).length;
}

function validateUsername(value) {
  if (typeof value !== "string") fail(400, "Username must be 2–32 characters and contain no control characters.");
  const length = characterCount(value);
  if (length < 2 || length > 32 || /\p{Cc}/u.test(value)) {
    fail(400, "Username must be 2–32 characters and contain no control characters.");
  }
  return value;
}

function normalizeEmail(value) {
  if (typeof value !== "string") fail(400, "Enter a valid email address.");
  const email = value.trim().toLowerCase();
  const at = email.indexOf("@");
  const local = at < 0 ? "" : email.slice(0, at);
  const domain = at < 0 ? "" : email.slice(at + 1);
  if (
    new TextEncoder().encode(email).byteLength > 254
    || !local
    || !domain.includes(".")
    || /\s/u.test(email)
    || (email.match(/@/g) ?? []).length !== 1
    || domain.startsWith(".")
    || domain.endsWith(".")
  ) {
    fail(400, "Enter a valid email address.");
  }
  return email;
}

function validatePassword(password) {
  if (typeof password !== "string" || characterCount(password) < 8 || characterCount(password) > 128) {
    fail(400, "Password must be between 8 and 128 characters.");
  }
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const passwordKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const digest = new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2",
    salt,
    iterations: PASSWORD_ITERATIONS,
    hash: "SHA-256",
  }, passwordKey, 256));
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${base64Url(salt)}$${base64Url(digest)}`;
}

async function verifyPassword(password, hash) {
  if (typeof hash !== "string") return false;
  const parts = hash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations !== PASSWORD_ITERATIONS) {
    return false;
  }
  let salt;
  let expected;
  try {
    salt = base64UrlDecode(parts[2]);
    expected = base64UrlDecode(parts[3]);
  } catch {
    return false;
  }
  if (salt.length !== 16 || expected.length !== 32) return false;

  const passwordKey = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const actual = new Uint8Array(await crypto.subtle.deriveBits({
    name: "PBKDF2",
    salt,
    iterations,
    hash: "SHA-256",
  }, passwordKey, 256));
  let difference = 0;
  for (let index = 0; index < expected.length; index += 1) {
    difference |= expected[index] ^ actual[index];
  }
  return difference === 0;
}

function uniqueConstraint(error, column) {
  return String(error).includes(`UNIQUE constraint failed: ${column}`);
}

async function register(request, db) {
  const body = await readJson(request);
  const username = validateUsername(typeof body.username === "string" ? body.username.trim() : body.username);
  const email = normalizeEmail(body.email);
  validatePassword(body.password);

  const existing = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
  if (existing) fail(409, "An account with that email already exists.");

  const user = { id: randomToken(), username, email };
  const token = randomToken();
  const createdAt = timestamp();
  const expiresAt = createdAt + SESSION_SECONDS;
  const passwordHash = await hashPassword(body.password);
  try {
    await db.batch([
      db.prepare(
        "INSERT INTO users (id, username, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
      ).bind(user.id, username, email, passwordHash, createdAt),
      db.prepare(
        "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)",
      ).bind(await sha256Hex(token), user.id, expiresAt),
    ]);
  } catch (error) {
    if (uniqueConstraint(error, "users.email")) {
      fail(409, "An account with that email already exists.");
    }
    throw error;
  }

  return jsonResponse({ user }, 201, { "Set-Cookie": sessionCookie(token, request) });
}

async function login(request, db) {
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  if (typeof body.password !== "string" || !body.password || characterCount(body.password) > 128) {
    fail(400, "Email or password is invalid.");
  }

  const row = await db.prepare(
    "SELECT id, username, email, password_hash FROM users WHERE email = ?",
  ).bind(email).first();
  const verified = row
    ? await verifyPassword(body.password, row.password_hash)
    : (await hashPassword(body.password), false);
  if (!row || !verified) fail(401, "Email or password is incorrect.");

  const token = await createSession(db, row.id);
  return jsonResponse({ user: { id: row.id, username: row.username, email: row.email } }, 200, {
    "Set-Cookie": sessionCookie(token, request),
  });
}

async function handleAuth(request, db, parts) {
  const method = request.method;
  if (parts[2] === "register" && method === "POST") return register(request, db);
  if (parts[2] === "login" && method === "POST") return login(request, db);
  if (parts[2] === "me" && method === "GET") {
    return jsonResponse({ user: await currentUser(request, db) });
  }
  if (parts[2] === "logout" && method === "POST") {
    const token = cookieToken(request);
    if (token) {
      await db.prepare("DELETE FROM sessions WHERE token_hash = ?")
        .bind(await sha256Hex(token))
        .run();
    }
    return noContentResponse({ "Set-Cookie": clearedSessionCookie(request) });
  }
  return null;
}

function normalizeShortcutUrl(input) {
  if (typeof input !== "string" || !input.trim() || input.length > 2048) {
    fail(400, "Enter a valid website URL.");
  }
  const value = input.trim();
  let url;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    fail(400, "Enter a valid website URL.");
  }
  if (
    !["http:", "https:"].includes(url.protocol)
    || url.username
    || url.password
    || !url.hostname
    || url.port
  ) {
    fail(400, "Only public HTTP or HTTPS website URLs are supported.");
  }
  url.hash = "";
  return url.href;
}

function validateShortcutName(value) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || characterCount(name) > 64 || /\p{Cc}/u.test(name)) {
    fail(400, "Name must be between 1 and 64 characters.");
  }
  return name;
}

function validateCourse(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || characterCount(name) > 64 || /\p{Cc}/u.test(name)) {
    fail(400, "Course name must be between 1 and 64 characters.");
  }
  if (!isColor(body.color)) fail(400, "Enter a valid course color.");
  return { name, color: body.color };
}

async function validateCourseOwnership(db, userId, courseId) {
  if (courseId === null || courseId === undefined || courseId === "") return null;
  if (typeof courseId !== "string") fail(400, "Course selection is invalid.");
  const course = await db.prepare(
    "SELECT id FROM courses WHERE id = ? AND user_id = ?",
  ).bind(courseId, userId).first();
  if (!course) fail(400, "Course not found.");
  return courseId;
}

async function listCourses(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    "SELECT id, name, color, created_at FROM courses WHERE user_id = ? ORDER BY name COLLATE NOCASE, id",
  ).bind(user.id).all();
  return jsonResponse({ courses: result.results });
}

async function saveCourse(request, db, id = null) {
  const user = await requireUser(request, db);
  const course = validateCourse(await readJson(request));
  if (id) {
    try {
      const [result] = await db.batch([
        db.prepare("UPDATE courses SET name = ?, color = ? WHERE id = ? AND user_id = ?")
          .bind(course.name, course.color, id, user.id),
        db.prepare("UPDATE time_topics SET name = ? WHERE course_id = ? AND user_id = ?")
          .bind(course.name, id, user.id),
      ]);
      if (result.meta.changes === 0) fail(404, "Course not found.");
    } catch (error) {
      if (uniqueConstraint(error, "courses.user_id, courses.name")) {
        fail(409, "A course with that name already exists.");
      }
      if (uniqueConstraint(error, "time_topics.user_id, time_topics.name")) {
        fail(409, "A topic with that name already exists.");
      }
      throw error;
    }
    const saved = await db.prepare(
      "SELECT created_at FROM courses WHERE id = ? AND user_id = ?",
    ).bind(id, user.id).first();
    return jsonResponse({ course: { id, ...course, created_at: saved.created_at } });
  }
  const courseId = randomToken();
  const createdAt = timestamp();
  try {
    // Every course is also a topic; one that already has its name is reused.
    await db.batch([
      db.prepare("INSERT INTO courses (id, user_id, name, color, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(courseId, user.id, course.name, course.color, createdAt),
      db.prepare("UPDATE time_topics SET course_id = ?, name = ? WHERE user_id = ? AND name = ? AND course_id IS NULL")
        .bind(courseId, course.name, user.id, course.name),
      db.prepare(
        `INSERT INTO time_topics (id, user_id, name, course_id) SELECT ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM time_topics WHERE course_id = ?)`,
      ).bind(randomToken(), user.id, course.name, courseId, courseId),
    ]);
  } catch (error) {
    if (
      uniqueConstraint(error, "courses.user_id, courses.name")
      || uniqueConstraint(error, "time_topics.user_id, time_topics.name")
    ) {
      fail(409, "A course with that name already exists.");
    }
    throw error;
  }
  return jsonResponse({ course: { id: courseId, ...course, created_at: createdAt } }, 201);
}

async function deleteCourse(request, db, id) {
  const user = await requireUser(request, db);
  const statements = ["shortcuts", "notes", "calendar_events", "grades", "time_topics"].map((table) =>
    db.prepare(`UPDATE ${table} SET course_id = NULL WHERE course_id = ? AND user_id = ?`)
      .bind(id, user.id));
  statements.push(
    db.prepare("DELETE FROM courses WHERE id = ? AND user_id = ?").bind(id, user.id),
  );
  const results = await db.batch(statements);
  if (results.at(-1)?.meta.changes === 0) fail(404, "Course not found.");
  return noContentResponse();
}

async function listShortcuts(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    "SELECT id, name, url, icon_data, course_id FROM shortcuts WHERE user_id = ? ORDER BY created_at, id",
  ).bind(user.id).all();
  return jsonResponse({ shortcuts: result.results });
}

async function createShortcut(request, db) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  const name = validateShortcutName(body.name);
  const url = normalizeShortcutUrl(body.url);
  const courseId = await validateCourseOwnership(db, user.id, body.course_id);
  const id = randomToken();
  const createdAt = timestamp();
  try {
    await db.prepare(
      `INSERT INTO shortcuts (id, user_id, name, url, icon_data, created_at, course_id)
       VALUES (?, ?, ?, ?, NULL, ?, ?)`,
    ).bind(id, user.id, name, url, createdAt, courseId).run();
  } catch (error) {
    if (uniqueConstraint(error, "shortcuts.user_id, shortcuts.url")) {
      fail(409, "That URL is already in your shortcuts.");
    }
    throw error;
  }
  return jsonResponse({
    shortcut: { id, name, url, icon_data: null, course_id: courseId },
  }, 201);
}

async function updateShortcut(request, db, id) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  const name = validateShortcutName(body.name);
  const url = normalizeShortcutUrl(body.url);
  const courseId = await validateCourseOwnership(db, user.id, body.course_id);
  try {
    const result = await db.prepare(
      "UPDATE shortcuts SET name = ?, url = ?, course_id = ? WHERE id = ? AND user_id = ?",
    ).bind(name, url, courseId, id, user.id).run();
    if (result.meta.changes === 0) fail(404, "Shortcut not found.");
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (uniqueConstraint(error, "shortcuts.user_id, shortcuts.url")) {
      fail(409, "That URL is already in your shortcuts.");
    }
    throw error;
  }
  return jsonResponse({
    shortcut: { id, name, url, icon_data: null, course_id: courseId },
  });
}

async function deleteOwned(request, db, table, id, label) {
  const user = await requireUser(request, db);
  const result = await db.prepare(`DELETE FROM ${table} WHERE id = ? AND user_id = ?`)
    .bind(id, user.id)
    .run();
  if (result.meta.changes === 0) fail(404, `${label} not found.`);
  return noContentResponse();
}

function validateNote(body) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const content = typeof body.content === "string" ? body.content : "";
  if (!title || characterCount(title) > 120 || /\p{Cc}/u.test(title)) {
    fail(400, "Note title must be between 1 and 120 characters.");
  }
  if (characterCount(content) > 50_000) {
    fail(400, "Note content must be 50,000 characters or fewer.");
  }
  if (typeof body.pinned !== "boolean") fail(400, "Note pin state is invalid.");
  return { title, content, pinned: body.pinned, course_id: body.course_id ?? null };
}

async function listNotes(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    `SELECT id, title, content, pinned, updated_at, course_id FROM notes
     WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id`,
  ).bind(user.id).all();
  return jsonResponse({
    notes: result.results.map((note) => ({ ...note, pinned: Boolean(note.pinned) })),
  });
}

async function saveNote(request, db, id = null) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  const note = validateNote(body);
  note.course_id = await validateCourseOwnership(db, user.id, note.course_id);
  const noteId = id ?? randomToken();
  const updatedAt = timestamp();
  if (id) {
    const result = await db.prepare(
      `UPDATE notes SET title = ?, content = ?, pinned = ?, updated_at = ?, course_id = ?
       WHERE id = ? AND user_id = ?`,
    ).bind(note.title, note.content, Number(note.pinned), updatedAt, note.course_id, id, user.id).run();
    if (result.meta.changes === 0) fail(404, "Note not found.");
  } else {
    await db.prepare(
      `INSERT INTO notes (id, user_id, title, content, pinned, updated_at, course_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(noteId, user.id, note.title, note.content, Number(note.pinned), updatedAt, note.course_id).run();
  }
  return jsonResponse({
    note: { id: noteId, ...note, updated_at: updatedAt },
  }, id ? 200 : 201);
}

function validateTaskText(value) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text || characterCount(text) > 300 || /\p{Cc}/u.test(text)) {
    fail(400, "Task must be between 1 and 300 characters.");
  }
  return text;
}

async function listTasks(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    `SELECT id, text, completed, created_at FROM tasks
     WHERE user_id = ? ORDER BY completed, created_at DESC, id`,
  ).bind(user.id).all();
  return jsonResponse({
    tasks: result.results.map((task) => ({ ...task, completed: Boolean(task.completed) })),
  });
}

async function createTask(request, db) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  const text = validateTaskText(body.text);
  const task = { id: randomToken(), text, completed: false, created_at: timestamp() };
  await db.prepare(
    "INSERT INTO tasks (id, user_id, text, completed, created_at) VALUES (?, ?, ?, 0, ?)",
  ).bind(task.id, user.id, text, task.created_at).run();
  return jsonResponse({ task }, 201);
}

async function updateTask(request, db, id) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  if (typeof body.completed !== "boolean") fail(400, "Task completion state is invalid.");
  const result = await db.prepare(
    "UPDATE tasks SET completed = ? WHERE id = ? AND user_id = ?",
  ).bind(Number(body.completed), id, user.id).run();
  if (result.meta.changes === 0) fail(404, "Task not found.");
  const task = await db.prepare(
    "SELECT id, text, completed, created_at FROM tasks WHERE id = ? AND user_id = ?",
  ).bind(id, user.id).first();
  if (!task) fail(404, "Task not found.");
  return jsonResponse({ task: { ...task, completed: Boolean(task.completed) } });
}

function validateTimeEntry(body) {
  const startedAt = body.started_at;
  const endedAt = body.ended_at ?? null;
  const valid = (value) => Number.isInteger(value) && value >= 0 && value <= MAX_TIMESTAMP;
  if (!valid(startedAt)) fail(400, "Enter a valid start time.");
  if (endedAt !== null && !valid(endedAt)) fail(400, "Enter a valid end time.");
  if (endedAt !== null && endedAt < startedAt) fail(400, "End time cannot be before the start time.");
  return { started_at: startedAt, ended_at: endedAt, topic_id: body.topic_id ?? null };
}

async function listTimeTopics(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    "SELECT id, name, course_id FROM time_topics WHERE user_id = ? ORDER BY name, id",
  ).bind(user.id).all();
  return jsonResponse({ topics: result.results });
}

async function requireEditableTopic(db, userId, id) {
  const topic = await db.prepare("SELECT course_id FROM time_topics WHERE id = ? AND user_id = ?")
    .bind(id, userId).first();
  if (!topic) fail(404, "Topic not found.");
  if (topic.course_id !== null) fail(409, "This topic belongs to a course.");
}

async function deleteTimeTopic(request, db, id) {
  const user = await requireUser(request, db);
  await requireEditableTopic(db, user.id, id);
  return deleteOwned(request, db, "time_topics", id, "Topic");
}

async function saveTimeTopic(request, db, id = null) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || characterCount(name) > 64 || /\p{Cc}/u.test(name)) {
    fail(400, "Topic name must be between 1 and 64 characters.");
  }
  if (id) await requireEditableTopic(db, user.id, id);
  const topic = { id: id ?? randomToken(), name, course_id: null };
  try {
    const result = await (id
      ? db.prepare("UPDATE time_topics SET name = ? WHERE id = ? AND user_id = ?").bind(name, id, user.id)
      : db.prepare("INSERT INTO time_topics (id, user_id, name) VALUES (?, ?, ?)").bind(topic.id, user.id, name)
    ).run();
    if (id && result.meta.changes === 0) fail(404, "Topic not found.");
  } catch (error) {
    if (uniqueConstraint(error, "time_topics.user_id, time_topics.name")) {
      fail(409, "A topic with that name already exists.");
    }
    throw error;
  }
  return jsonResponse({ topic }, id ? 200 : 201);
}

async function validateTopicOwnership(db, userId, topicId) {
  if (topicId === null) return;
  if (typeof topicId !== "string") fail(400, "Topic selection is invalid.");
  const topic = await db.prepare("SELECT id FROM time_topics WHERE id = ? AND user_id = ?")
    .bind(topicId, userId).first();
  if (!topic) fail(400, "Topic not found.");
}

function validateTimeGoal(body) {
  const maximum = typeof body.period === "string" && Object.hasOwn(MAX_GOAL_MINUTES, body.period)
    ? MAX_GOAL_MINUTES[body.period]
    : fail(400, "Choose a supported goal period.");
  if (!Number.isInteger(body.minutes) || body.minutes < 1) fail(400, "Enter a goal above zero.");
  if (body.minutes > maximum) fail(400, "The goal is longer than its period.");
  if (!isCalendarDate(body.from_date)) fail(400, "Goal start date is invalid.");
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (characterCount(name) > 64 || /\p{Cc}/u.test(name)) fail(400, "Goal name must be 64 characters or fewer.");
  return {
    from_date: body.from_date,
    topic_id: body.topic_id ?? null,
    period: body.period,
    minutes: body.minutes,
    name,
  };
}

async function goalVersions(db, userId, goalId) {
  const result = await db.prepare(
    `SELECT from_date, topic_id, period, minutes, name, closed_on FROM time_goals
     WHERE goal_id = ? AND user_id = ? ORDER BY from_date`,
  ).bind(goalId, userId).all();
  return result.results;
}

async function listTimeGoals(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    `SELECT goal_id, from_date, topic_id, period, minutes, name, closed_on FROM time_goals
     WHERE user_id = ? ORDER BY goal_id, from_date`,
  ).bind(user.id).all();
  const goals = [];
  for (const { goal_id: id, ...version } of result.results) {
    if (goals.at(-1)?.id !== id) goals.push({ id, versions: [] });
    goals.at(-1).versions.push(version);
  }
  return jsonResponse({ goals });
}

async function saveTimeGoal(request, db, id = null) {
  const user = await requireUser(request, db);
  const goal = validateTimeGoal(await readJson(request));
  await validateTopicOwnership(db, user.id, goal.topic_id);
  if (id && (await goalVersions(db, user.id, id)).length === 0) fail(404, "Goal not found.");
  const goalId = id ?? randomToken();
  // A new version replaces any version that starts on or after it.
  await db.batch([
    db.prepare("DELETE FROM time_goals WHERE goal_id = ? AND user_id = ? AND from_date >= ?")
      .bind(goalId, user.id, goal.from_date),
    db.prepare(
      "INSERT INTO time_goals (goal_id, from_date, user_id, topic_id, period, minutes, name) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ).bind(goalId, goal.from_date, user.id, goal.topic_id, goal.period, goal.minutes, goal.name),
  ]);
  return jsonResponse(
    { goal: { id: goalId, versions: await goalVersions(db, user.id, goalId) } },
    id ? 200 : 201,
  );
}

async function closeTimeGoal(request, db, id) {
  const user = await requireUser(request, db);
  const body = await readJson(request);
  const closedOn = body.closed_on ?? null;
  if (closedOn !== null && !isCalendarDate(closedOn)) fail(400, "Goal closing date is invalid.");
  const result = await db.prepare(
    `UPDATE time_goals SET closed_on = ? WHERE goal_id = ? AND user_id = ?
     AND from_date = (SELECT MAX(from_date) FROM time_goals WHERE goal_id = ?)`,
  ).bind(closedOn, id, user.id, id).run();
  if (result.meta.changes === 0) fail(404, "Goal not found.");
  return jsonResponse({ goal: { id, versions: await goalVersions(db, user.id, id) } });
}

async function deleteTimeGoal(request, db, id) {
  const user = await requireUser(request, db);
  const result = await db.prepare("DELETE FROM time_goals WHERE goal_id = ? AND user_id = ?")
    .bind(id, user.id).run();
  if (result.meta.changes === 0) fail(404, "Goal not found.");
  return noContentResponse();
}

async function listTimeEntries(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    `SELECT id, started_at, ended_at, topic_id FROM time_entries
     WHERE user_id = ? ORDER BY started_at DESC, id`,
  ).bind(user.id).all();
  return jsonResponse({ entries: result.results });
}

async function saveTimeEntry(request, db, id = null) {
  const user = await requireUser(request, db);
  const entry = validateTimeEntry(await readJson(request));
  await validateTopicOwnership(db, user.id, entry.topic_id);
  const entryId = id ?? randomToken();
  if (id) {
    const result = await db.prepare(
      "UPDATE time_entries SET started_at = ?, ended_at = ?, topic_id = ? WHERE id = ? AND user_id = ?",
    ).bind(entry.started_at, entry.ended_at, entry.topic_id, id, user.id).run();
    if (result.meta.changes === 0) fail(404, "Time entry not found.");
  } else {
    await db.prepare(
      "INSERT INTO time_entries (id, user_id, started_at, ended_at, topic_id) VALUES (?, ?, ?, ?, ?)",
    ).bind(entryId, user.id, entry.started_at, entry.ended_at, entry.topic_id).run();
  }
  return jsonResponse({ entry: { id: entryId, ...entry } }, id ? 200 : 201);
}

function validateGrade(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (characterCount(name) > 120 || /\p{Cc}/u.test(name)) {
    fail(400, "Grade name must be 120 characters or fewer.");
  }
  // Hundredths of a point out of 20.
  const grade = body.grade ?? null;
  if (grade !== null && (!Number.isInteger(grade) || grade < 0 || grade > 2_000)) {
    fail(400, "Grade must be between 0 and 20.");
  }
  const gradeDate = body.grade_date ?? null;
  if (gradeDate !== null && !isCalendarDate(gradeDate)) fail(400, "Enter a valid grade date.");
  return { course_id: body.course_id ?? null, name, grade, grade_date: gradeDate };
}

async function listGrades(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    `SELECT id, course_id, name, grade, grade_date FROM grades
     WHERE user_id = ? ORDER BY grade_date IS NULL, grade_date, id`,
  ).bind(user.id).all();
  return jsonResponse({ grades: result.results });
}

async function saveGrade(request, db, id = null) {
  const user = await requireUser(request, db);
  const grade = validateGrade(await readJson(request));
  await validateCourseOwnership(db, user.id, grade.course_id);
  const gradeId = id ?? randomToken();
  const values = [grade.course_id, grade.name, grade.grade, grade.grade_date];
  if (id) {
    const result = await db.prepare(
      "UPDATE grades SET course_id = ?, name = ?, grade = ?, grade_date = ? WHERE id = ? AND user_id = ?",
    ).bind(...values, id, user.id).run();
    if (result.meta.changes === 0) fail(404, "Grade not found.");
  } else {
    await db.prepare(
      "INSERT INTO grades (course_id, name, grade, grade_date, id, user_id) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(...values, gradeId, user.id).run();
  }
  return jsonResponse({ grade: { id: gradeId, ...grade } }, id ? 200 : 201);
}

function isCalendarDate(value) {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1 || month < 1 || month > 12) return false;
  const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return day >= 1 && day <= monthDays[month - 1];
}

function normalizeCalendarTime(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value)) {
    fail(400, "Enter a valid calendar time.");
  }
  const [hour, minute] = value.split(":").map(Number);
  if (hour > 23 || minute > 59) fail(400, "Enter a valid calendar time.");
  return value;
}

function validateCalendarEvent(body) {
  const title = typeof body.title === "string" ? body.title.trim() : "";
  const description = typeof body.description === "string" ? body.description : "";
  if (!title || characterCount(title) > 120 || /\p{Cc}/u.test(title)) {
    fail(400, "Calendar title must be between 1 and 120 characters.");
  }
  if (characterCount(description) > 4000) {
    fail(400, "Calendar description must be 4,000 characters or fewer.");
  }
  if (!isColor(body.color)) fail(400, "Enter a valid calendar color.");
  if (!["event", "class"].includes(body.event_type)) {
    fail(400, "Calendar item type must be event or class.");
  }
  if (
    !["once", "weekly"].includes(body.schedule)
    || (body.event_type === "event" && body.schedule !== "once")
    || (body.event_type === "class" && body.schedule !== "weekly")
  ) {
    fail(400, "Events must be one-day items and classes must repeat weekly.");
  }
  if (!Number.isInteger(body.reminder_days) || body.reminder_days < 0 || body.reminder_days > 30) {
    fail(400, "Calendar reminders can be set up to 30 days before.");
  }

  let eventDate = null;
  let startDate = null;
  let endDate = null;
  let weekdays = [];
  if (body.schedule === "once") {
    if (!isCalendarDate(body.event_date)) fail(400, "Choose a valid date for this event.");
    eventDate = body.event_date;
  } else {
    if (!isCalendarDate(body.start_date)) fail(400, "Choose a valid class start date.");
    if (!isCalendarDate(body.end_date)) fail(400, "Choose a valid class end date.");
    if (body.end_date < body.start_date) {
      fail(400, "Class end date must be on or after its start date.");
    }
    if (!Array.isArray(body.weekdays)) {
      fail(400, "Choose at least one valid weekday for this class.");
    }
    weekdays = [...new Set(body.weekdays)].sort((a, b) => a - b);
    if (!weekdays.length || weekdays.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) {
      fail(400, "Choose at least one valid weekday for this class.");
    }
    startDate = body.start_date;
    endDate = body.end_date;
  }

  const startTime = normalizeCalendarTime(body.start_time);
  const endTime = normalizeCalendarTime(body.end_time);
  if (
    (startTime === null) !== (endTime === null)
    || (startTime !== null && startTime >= endTime)
  ) {
    fail(400, "Provide a valid start and end time, with the end later than the start.");
  }

  return {
    title,
    description,
    color: body.color,
    event_type: body.event_type,
    schedule: body.schedule,
    event_date: eventDate,
    start_date: startDate,
    end_date: endDate,
    weekdays,
    start_time: startTime,
    end_time: endTime,
    reminder_days: body.reminder_days,
    course_id: body.course_id ?? null,
  };
}

function calendarEventFromRow(row) {
  let weekdays;
  try {
    weekdays = JSON.parse(row.weekdays);
  } catch {
    fail(500, "Stored calendar data is invalid.");
  }
  if (!Array.isArray(weekdays)) fail(500, "Stored calendar data is invalid.");
  return { ...row, weekdays, reminder_days: Number(row.reminder_days) };
}

async function listCalendarEvents(request, db) {
  const user = await requireUser(request, db);
  const result = await db.prepare(
    `SELECT id, title, description, color, event_type, schedule, event_date,
            start_date, end_date, weekdays, start_time, end_time, reminder_days, course_id
     FROM calendar_events
     WHERE user_id = ?
     ORDER BY COALESCE(event_date, start_date), title`,
  ).bind(user.id).all();
  return jsonResponse({ events: result.results.map(calendarEventFromRow) });
}

async function saveCalendarEvent(request, db, id = null) {
  const user = await requireUser(request, db);
  const event = validateCalendarEvent(await readJson(request));
  event.course_id = await validateCourseOwnership(db, user.id, event.course_id);
  const eventId = id ?? randomToken();
  const values = [
    event.title,
    event.description,
    event.color,
    event.event_type,
    event.schedule,
    event.event_date,
    event.start_date,
    event.end_date,
    JSON.stringify(event.weekdays),
    event.start_time,
    event.end_time,
    event.reminder_days,
    event.course_id,
  ];

  if (id) {
    const result = await db.prepare(
      `UPDATE calendar_events SET title = ?, description = ?, color = ?, event_type = ?,
       schedule = ?, event_date = ?, start_date = ?, end_date = ?, weekdays = ?,
       start_time = ?, end_time = ?, reminder_days = ?, course_id = ?
       WHERE id = ? AND user_id = ?`,
    ).bind(...values, id, user.id).run();
    if (result.meta.changes === 0) fail(404, "Calendar event not found.");
  } else {
    await db.prepare(
      `INSERT INTO calendar_events
       (id, user_id, title, description, color, event_type, schedule, event_date,
        start_date, end_date, weekdays, start_time, end_time, reminder_days, course_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(eventId, user.id, ...values).run();
  }
  return jsonResponse({ event: { id: eventId, ...event } }, id ? 200 : 201);
}

function hexToBytes(value) {
  if (typeof value !== "string" || !/^[0-9a-fA-F]{64}$/.test(value)) return null;
  return Uint8Array.from(value.match(/.{2}/g), (pair) => Number.parseInt(pair, 16));
}

function base64Url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64UrlDecode(value) {
  const normalized = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normalized + "=".repeat((4 - (normalized.length % 4)) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function tokenEncryptionKey(env) {
  if (!env.JWT_ENCRYPTION_KEY) return null;
  const keyBytes = hexToBytes(env.JWT_ENCRYPTION_KEY);
  if (!keyBytes) fail(500, "JWT_ENCRYPTION_KEY must be 64 hexadecimal characters.");
  return crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
}

function validateUniversityToken(token) {
  if (typeof token !== "string" || new TextEncoder().encode(token).byteLength > MAX_UNIVERSITY_TOKEN_BYTES) {
    fail(400, "University token must be 16 KB or smaller.");
  }
  if (!token) fail(400, "University token cannot be empty.");
  if (/[\s\p{Cc}]/u.test(token)) {
    fail(400, "University token must not contain whitespace or control characters.");
  }
}

async function universityTokenStatus(request, db, env, user, method) {
  const key = await tokenEncryptionKey(env);
  if (method === "GET") {
    const row = await db.prepare(
      "SELECT updated_at FROM university_tokens WHERE user_id = ?",
    ).bind(user.id).first();
    return jsonResponse({
      enabled: key !== null,
      saved: row !== null,
      updated_at: row?.updated_at ?? null,
    });
  }
  if (method === "DELETE") {
    await db.prepare("DELETE FROM university_tokens WHERE user_id = ?").bind(user.id).run();
    return jsonResponse({ enabled: key !== null, saved: false, updated_at: null });
  }
  if (method !== "PUT") return null;
  if (!key) fail(503, "University token storage is not configured on the backend.");

  const body = await readJson(request);
  validateUniversityToken(body.token);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    key,
    new TextEncoder().encode(body.token.trim()),
  ));
  const updatedAt = timestamp();
  await db.prepare(
    `INSERT INTO university_tokens (user_id, nonce, ciphertext, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       nonce = excluded.nonce,
       ciphertext = excluded.ciphertext,
       updated_at = excluded.updated_at`,
  ).bind(user.id, base64Url(nonce), base64Url(encrypted), updatedAt).run();
  return jsonResponse({ enabled: true, saved: true, updated_at: updatedAt });
}

async function routeApi(request, env) {
  try {
    const db = database(env);
    const parts = new URL(request.url).pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const method = request.method;
    let response = null;

    if (parts[1] === "auth") {
      response = await handleAuth(request, db, parts);
    } else if (parts.length === 2 && parts[1] === "courses") {
      if (method === "GET") response = await listCourses(request, db);
      if (method === "POST") response = await saveCourse(request, db);
    } else if (parts.length === 3 && parts[1] === "courses") {
      if (method === "PUT") response = await saveCourse(request, db, parts[2]);
      if (method === "DELETE") response = await deleteCourse(request, db, parts[2]);
    } else if (parts.length === 2 && parts[1] === "shortcuts") {
      if (method === "GET") response = await listShortcuts(request, db);
      if (method === "POST") response = await createShortcut(request, db);
    } else if (parts.length === 3 && parts[1] === "shortcuts" && method === "DELETE") {
      response = await deleteOwned(request, db, "shortcuts", parts[2], "Shortcut");
    } else if (parts.length === 3 && parts[1] === "shortcuts" && method === "PUT") {
      response = await updateShortcut(request, db, parts[2]);
    } else if (parts.length === 2 && parts[1] === "notes") {
      if (method === "GET") response = await listNotes(request, db);
      if (method === "POST") response = await saveNote(request, db);
    } else if (parts.length === 3 && parts[1] === "notes") {
      if (method === "PUT") response = await saveNote(request, db, parts[2]);
      if (method === "DELETE") response = await deleteOwned(request, db, "notes", parts[2], "Note");
    } else if (parts.length === 2 && parts[1] === "tasks") {
      if (method === "GET") response = await listTasks(request, db);
      if (method === "POST") response = await createTask(request, db);
    } else if (parts.length === 3 && parts[1] === "tasks") {
      if (method === "PATCH") response = await updateTask(request, db, parts[2]);
      if (method === "DELETE") response = await deleteOwned(request, db, "tasks", parts[2], "Task");
    } else if (parts.length === 2 && parts[1] === "grades") {
      if (method === "GET") response = await listGrades(request, db);
      if (method === "POST") response = await saveGrade(request, db);
    } else if (parts.length === 3 && parts[1] === "grades") {
      if (method === "PUT") response = await saveGrade(request, db, parts[2]);
      if (method === "DELETE") response = await deleteOwned(request, db, "grades", parts[2], "Grade");
    } else if (parts.length === 2 && parts[1] === "time-topics") {
      if (method === "GET") response = await listTimeTopics(request, db);
      if (method === "POST") response = await saveTimeTopic(request, db);
    } else if (parts.length === 3 && parts[1] === "time-topics") {
      if (method === "PUT") response = await saveTimeTopic(request, db, parts[2]);
      if (method === "DELETE") response = await deleteTimeTopic(request, db, parts[2]);
    } else if (parts.length === 2 && parts[1] === "time-goals") {
      if (method === "GET") response = await listTimeGoals(request, db);
      if (method === "POST") response = await saveTimeGoal(request, db);
    } else if (parts.length === 3 && parts[1] === "time-goals") {
      if (method === "PUT") response = await saveTimeGoal(request, db, parts[2]);
      if (method === "DELETE") response = await deleteTimeGoal(request, db, parts[2]);
    } else if (parts.length === 4 && parts[1] === "time-goals" && parts[3] === "closed") {
      if (method === "PUT") response = await closeTimeGoal(request, db, parts[2]);
    } else if (parts.length === 2 && parts[1] === "time-entries") {
      if (method === "GET") response = await listTimeEntries(request, db);
      if (method === "POST") response = await saveTimeEntry(request, db);
    } else if (parts.length === 3 && parts[1] === "time-entries") {
      if (method === "PUT") response = await saveTimeEntry(request, db, parts[2]);
      if (method === "DELETE") response = await deleteOwned(request, db, "time_entries", parts[2], "Time entry");
    } else if (parts.length === 3 && parts[1] === "calendar" && parts[2] === "events") {
      if (method === "GET") response = await listCalendarEvents(request, db);
      if (method === "POST") response = await saveCalendarEvent(request, db);
    } else if (parts.length === 4 && parts[1] === "calendar" && parts[2] === "events") {
      if (method === "PUT") response = await saveCalendarEvent(request, db, parts[3]);
      if (method === "DELETE") {
        response = await deleteOwned(request, db, "calendar_events", parts[3], "Calendar event");
      }
    } else if (
      parts.length === 4
      && parts[1] === "integrations"
      && parts[2] === "university"
      && parts[3] === "token"
    ) {
      const user = await requireUser(request, db);
      response = await universityTokenStatus(request, db, env, user, method);
    }

    if (response) return response;
    return jsonResponse({ error: "API endpoint not found." }, 404);
  } catch (error) {
    if (error instanceof ApiError) return jsonResponse({ error: error.message }, error.status);
    console.error("Cloudflare Worker API request failed.", error);
    return jsonResponse({ error: "An internal server error occurred." }, 500);
  }
}

export default {
  async fetch(request, env) {
    const pathname = new URL(request.url).pathname;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      return routeApi(request, env);
    }
    return env.ASSETS.fetch(request);
  },
};
