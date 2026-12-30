# Study Central

Study Central is a React + TypeScript frontend with a Rust backend for local development and a Cloudflare Worker + D1 option for deployment. It supports account creation with username, email, and password, email/password login, session restore, and logout. Signed-in users can organize notes, website shortcuts, and calendar items into courses; create, edit, view, search, and remove their shortcuts; pin notes to the dashboard; manage a server-saved to-do list; maintain a calendar of one-day events and recurring classes; and save a university token to their account.

The frontend caches only the signed-in profile in browser local storage so the dashboard can appear immediately on refresh. Passwords and session credentials stay out of local storage; the server validates the HttpOnly session cookie.

The workspace is only shown after the backend validates the session. Signed-out users are sent to `/login`; successful login or registration returns them to `/`.

## Run locally

Install frontend dependencies once:

```sh
cd frontend
npm install
cd ..
```

Start the backend and frontend in separate terminals from the project root:

```sh
./run_backend.sh
```

```sh
./run_frontend.sh
```

The frontend is served by Vite, which proxies `/api` requests to the Rust backend on `127.0.0.1:3001`. The backend creates its SQLite database at `backend/data/studyspace.sqlite`.

`run_frontend.sh` signs the browser in automatically with a local development account (`dev@studyspace.test` / `studyspace-dev`), creating it on first use. Start the backend first; if the page opened before the backend was ready, reload it. Logging out lasts until the next page load. To use the normal login screen, run `DEV_AUTO_LOGIN=0 ./run_frontend.sh`. This only exists in the Vite development server, never in production builds.

Open **Notes** from the left navigation to create, edit, pin, and delete notes. Notes are stored in the backend database per account; pinned notes also appear on the dashboard.

Open **Courses** to create and color-code subjects (new ones get a random color, which you can change with a color wheel or an RGB value), browse all materials, or view items grouped by course. Add notes, websites, and calendar items directly from the Courses page; when inside a course, new items default to that course. The forms let you choose a different course or leave an item unassigned. Existing items can still be managed from their dedicated pages. Deleting a course keeps its materials and moves them back to Unassigned.

The local Rust backend creates and upgrades its course tables and associations at startup. Cloudflare D1 uses the ordered migrations in `migrations/`; `npm run deploy:worker` applies pending migrations before deploying the Worker.

### Troubleshooting API 404s

If `/api/courses` returns an empty `404` during local development, the backend process may still be running an older build that does not include the courses route. Stop that backend process and restart it with `./run_backend.sh`; do not start a second backend on the same port. To check the local API directly, `curl -i http://127.0.0.1:3001/api/courses` should return a JSON `401` when you are not signed in, rather than a `404`.

For a deployed Cloudflare Worker, deploy the current code and apply D1 migrations with `npm run deploy:worker`. A Worker with an older deployment may not serve the courses route.

The dashboard to-do list lets you add tasks, mark them complete or incomplete, and remove them. Tasks are stored in the backend database per account.

Open **Calendar** from the left navigation to add one-day events or weekly classes with inclusive start and end dates, descriptions, times, and color labels. Set a reminder from 1 to 30 days ahead (or leave it at no reminder); reminders appear under the bell and on the Notifications page. Calendar items are stored in the backend database per account.

Open **Hours** from the left navigation to track time. Pick a day (today by default) and a start time, with or without an end time; unfinished entries can be ended later with **End now** or by editing them. An end time earlier than the start counts as the next day. Use **Topics** to create topics such as a subject or project, then choose one when adding or editing hours, or leave the entry without one. Every course is also a topic, and a topic with the same name as a course becomes that course's topic; edit those through the course. Deleting a topic keeps its hours but deletes its goals, while deleting a course leaves its topic, hours, and goals. The page lists every entry, newest first, with the total of finished entries, and can be filtered by day and topic. Entries are stored in the backend database per account.

Open **Grades** to record results out of 20, grouped by course. Only the course is needed: type to find one, or to add a new one without leaving the form. The grade, date, and name can be filled in later, and a score such as `29/40` or a percentage is converted. Filter by course, result (9.5 or more is a pass), and dates. Courses can be added, edited, and deleted here too. Deleting a course keeps its grades without a course.

Open **Goals** inside Hours to set a target in hours and minutes for one topic or for all topics, with a name if you like. A goal is a total by default, or daily, weekly (Monday to Sunday), or monthly; these restart by themselves and keep a history of each past period with its hours and whether it was completed. Only finished entries count, on the day they started. Changing a goal applies from the current period on, while correcting an old entry also corrects the result of its period. **Close** makes a goal inactive: it stops counting hours and restarting, moves to the end of the list, and keeps its history. **Reopen** makes it active again, without recording the time it was closed as missed.

Edit or remove a shortcut from its card on the dashboard. The local Rust backend fetches a site's `/favicon.ico` when a shortcut is added or edited and saves a small supported image with that shortcut. If an icon is unavailable, the shortcut still works with a generic icon. Favicon requests are limited to public HTTP(S) hosts and standard web ports; private or local network addresses and redirects are not fetched. Shortcut URLs belong to the account that created them.

## Cloudflare Workers deployment

The Worker serves the frontend and handles same-origin `/api` requests using D1. There is no separate API server or `API_ORIGIN`.

1. The `study-central` D1 database is configured in `wrangler.toml` with database ID `41665065-15cb-46a3-a96b-c290c04b96d1`. If recreating the database, create it with `npm run d1:create` and replace the ID in `wrangler.toml` with the new one.
2. In the Worker's **Settings → Variables and Secrets**, add `JWT_ENCRYPTION_KEY` as a secret if you want to enable encrypted university-token storage. Use a randomly generated 32-byte (64-character hex) key and keep it stable; changing or losing it makes saved tokens unreadable.
3. In the Cloudflare Workers Builds settings, set the build command to `npm run build` and the deploy command to `npm run deploy:worker`. Pending D1 migrations are applied before the Worker is deployed. This also happens with the default `npx wrangler deploy` command when Cloudflare builds `main`; if a migration fails, the new version is not deployed. Cloudflare must have permission to deploy the Worker and apply D1 migrations.

The Worker uses PBKDF2-SHA256 with 50,000 iterations to target Cloudflare Workers Free's 10 ms CPU budget. This is a security compromise versus the stronger password-hashing settings recommended for production. See [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/#cpu-time). Upgrade to Workers Paid and use a stronger password hash before relying on this for sensitive or production accounts.

After a successful deployment, open the Worker URL shown in Cloudflare's Worker overview. Existing SQLite data and accounts are not imported automatically. New Worker accounts use PBKDF2-SHA256 password hashes, so moving existing accounts requires a separate data and password-transition plan.

For local Worker development, run `npx wrangler dev` after setting the D1 database ID. Local D1 migrations can be applied with `npx wrangler d1 migrations apply study-central --local`.

## Nginx deployment

For deployments where the Rust API and frontend are hosted together on a VPS, the project-root [nginx.conf](./nginx.conf) serves the frontend from `/var/www/study-central` and proxies `/api` requests to the backend on `127.0.0.1:3001`. Build with `npm run build`, copy `frontend/dist/.` into the configured web root, and configure TLS before public use.

## Backend configuration

- `BIND_ADDR` — backend listen address (default `127.0.0.1:3001`)
- `STUDYSPACE_DATA_DIR` — SQLite data directory (default `backend/data` when started with `run_backend.sh`)
- `COOKIE_SECURE=true` — set the session cookie's `Secure` attribute when serving over HTTPS; leave unset for local HTTP development
- `JWT_ENCRYPTION_KEY` — 32-byte AES-256 key as 64 hexadecimal characters; required to enable encrypted university JWT storage. Loaded from the process environment or a root `.env` file for the Rust backend, and configured as a Worker secret for Cloudflare.
- `RUST_LOG` — tracing filter (default `studyspace_backend=info,tower_http=info`)

To enable token storage for local development, generate a key once and put it in a root `.env` file:

```sh
printf 'JWT_ENCRYPTION_KEY=%s\n' "$(openssl rand -hex 32)" > .env
chmod 600 .env
```

The root `.env` is ignored by Git. Keep the key stable; losing or changing it makes saved university tokens unreadable. For public deployments, supply it through a secret manager instead. Open the key icon in the signed-in header to manage the university token. The settings dialog stores the pasted JWT encrypted and never displays it again; it does not log in to or navigate the university website.

This starter is intended for local development. Before public deployment, use HTTPS, set `COOKIE_SECURE=true`, and add operational protections such as rate limiting and account recovery.
