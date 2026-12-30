# Studyspace backend

Rust HTTP API for Studyspace accounts, per-user website shortcuts, and encrypted university-token storage. Built with Axum and SQLite.

## Run

From the project root:

```sh
./run_backend.sh
```

Or from this directory:

```sh
./run.sh
```

The API listens on `127.0.0.1:3001` by default. Cargo compiles the service the first time it is run. The frontend's Vite development server proxies `/api` requests to this address.

## Configuration

- `BIND_ADDR` — listen address; defaults to `127.0.0.1:3001`.
- `STUDYSPACE_DATA_DIR` — directory for SQLite data; defaults to `data` relative to the backend working directory. The database file is `studyspace.sqlite`.
- `COOKIE_SECURE=true` — set the session cookie's `Secure` attribute when using HTTPS. Leave unset for local HTTP development.
- `JWT_ENCRYPTION_KEY` — 32-byte AES-256 key encoded as 64 hexadecimal characters. Required to enable saving university tokens. The backend loads it from the process environment or a root `.env` file.
- `RUST_LOG` — tracing filter; defaults to `studyspace_backend=info,tower_http=info`.

The backend creates the data directory, database, and tables automatically on startup. Keep the SQLite database and its directory backed up to preserve accounts and saved data.

To enable token storage for local development, generate a key once and put it in a root `.env` file:

```sh
printf 'JWT_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" > .env
chmod 600 .env
```

The root `.env` is ignored by Git. Keep this key stable; losing or changing it makes previously saved tokens unreadable. For public deployments, supply the key through a secret manager rather than a `.env` file.

## API

All endpoints are served under `/api`. Successful account creation and login set an HttpOnly, SameSite=Lax session cookie. Sessions expire after seven days.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/api/auth/register` | Create an account with `{ "username", "email", "password" }` and log in |
| `POST` | `/api/auth/login` | Log in with `{ "email", "password" }` |
| `GET` | `/api/auth/me` | Return the current user, or `{ "user": null }` |
| `POST` | `/api/auth/logout` | Revoke the current session |
| `GET` | `/api/shortcuts` | List the signed-in user's shortcuts |
| `POST` | `/api/shortcuts` | Add a shortcut with `{ "name", "url" }` |
| `DELETE` | `/api/shortcuts/{id}` | Remove a shortcut owned by the signed-in user |
| `GET` | `/api/notes` | List the signed-in user's notes, with pinned notes first |
| `POST` | `/api/notes` | Create a note with `{ "title", "content", "pinned" }` |
| `PUT` | `/api/notes/{id}` | Update a note's title, content, and pin state |
| `DELETE` | `/api/notes/{id}` | Delete a note owned by the signed-in user |
| `GET` | `/api/tasks` | List the signed-in user's tasks, with incomplete tasks first |
| `POST` | `/api/tasks` | Add a task with `{ "text": "..." }` |
| `PATCH` | `/api/tasks/{id}` | Mark a task complete or incomplete with `{ "completed": true }` |
| `DELETE` | `/api/tasks/{id}` | Remove a task owned by the signed-in user |
| `GET` | `/api/time-topics` | List the signed-in user's time topics |
| `POST` | `/api/time-topics` | Add a topic with `{ "name" }` |
| `PUT` | `/api/time-topics/{id}` | Rename a topic; topics with a `course_id` belong to a course and are renamed and removed through it |
| `DELETE` | `/api/time-topics/{id}` | Delete a topic and its goals; its time entries are kept without a topic |
| `GET` | `/api/time-goals` | List goals, each with its `versions` ordered by `from_date` (the last one is current) |
| `POST` | `/api/time-goals` | Add a goal with `{ "name", "topic_id", "period", "minutes", "from_date" }`; `period` is `total`, `daily`, `weekly`, or `monthly`, and a `null` topic covers all topics |
| `PUT` | `/api/time-goals/{id}` | Save a new version from `from_date`, replacing versions that start on or after it |
| `PUT` | `/api/time-goals/{id}/closed` | Close a goal with `{ "closed_on": "YYYY-MM-DD" }`, or reopen it with `null` |
| `DELETE` | `/api/time-goals/{id}` | Delete a goal and its history |
| `GET` | `/api/grades` | List grades by date |
| `POST` | `/api/grades` | Add a grade with `{ "course_id", "name", "grade", "grade_date" }`; `grade` is in hundredths of a point out of 20 (`1450` is 14.5), `name` may be empty, and the others may be `null` |
| `PUT` | `/api/grades/{id}` | Replace a grade |
| `DELETE` | `/api/grades/{id}` | Delete a grade |
| `GET` | `/api/time-entries` | List the signed-in user's time entries, newest first |
| `POST` | `/api/time-entries` | Add a time entry with `{ "started_at", "ended_at", "topic_id" }`; times are in Unix seconds, and `ended_at` and `topic_id` may be `null` |
| `PUT` | `/api/time-entries/{id}` | Replace a time entry's start, end, and topic |
| `DELETE` | `/api/time-entries/{id}` | Delete a time entry owned by the signed-in user |
| `GET` | `/api/calendar/events` | List the signed-in user's calendar events and classes |
| `POST` | `/api/calendar/events` | Create a one-day event or weekly class with title, description, color (`#rrggbb`), schedule, and reminder settings |
| `PUT` | `/api/calendar/events/{id}` | Update a calendar item owned by the signed-in user |
| `DELETE` | `/api/calendar/events/{id}` | Delete a calendar item owned by the signed-in user |
| `GET` | `/api/integrations/university/token` | Return whether this user has a saved token and whether encrypted token storage is enabled |
| `PUT` | `/api/integrations/university/token` | Save or replace the signed-in user's JWT with `{ "token": "..." }` |
| `DELETE` | `/api/integrations/university/token` | Delete the signed-in user's saved JWT |

Shortcut responses include `id`, `name`, `url`, and `icon_data`. `icon_data` is a data URL when a supported favicon was found; otherwise it is `null`. Shortcut URLs without a scheme are treated as HTTPS. Duplicate URLs are rejected per account.

Calendar create/update requests use `event_type: "event"` with `schedule: "once"` and an `event_date`, or `event_type: "class"` with `schedule: "weekly"`, inclusive `start_date`/`end_date`, and ISO weekday numbers in `weekdays`. Dates use `YYYY-MM-DD`; optional `start_time` and `end_time` must be supplied together. `reminder_days` ranges from 0 (off) to 30.

## Security notes

Passwords are hashed with Argon2id. Session tokens are random, stored in the database only as SHA-256 hashes, and sent in HttpOnly cookies. Shortcuts, notes, tasks, calendar events, and deletion operations are scoped to the authenticated user. Note titles are limited to 120 characters, note content to 50,000 characters, and task text to 300 characters. Calendar titles are limited to 120 characters, descriptions to 4,000 characters, reminders to 30 days, and class weekdays use ISO numbering (Monday=1 through Sunday=7).

University tokens are encrypted with AES-256-GCM before being written to SQLite. The encryption key comes from `JWT_ENCRYPTION_KEY` and is never stored in the database. The API never returns a saved token; it returns only whether one is saved and its update time. Tokens may be opaque values or JWTs; input is limited to 16 KB and cannot contain whitespace or control characters. The backend does not verify the token or use it to sign in to or navigate the university website.

Favicon retrieval is best-effort. The service looks for same-origin `link rel="icon"` declarations in the website HTML and falls back to `/favicon.ico`. It disables redirects and proxy environment variables, limits response sizes and timeouts, and rejects hosts that resolve to private or special-purpose IP ranges. Favicon failures do not prevent saving a shortcut.

This backend is intended as a local-development starter. For public deployment, use HTTPS with `COOKIE_SECURE=true` and add rate limiting, account recovery, and production monitoring.

## Tests

From the project root:

```sh
cargo test --manifest-path backend/Cargo.toml
```
