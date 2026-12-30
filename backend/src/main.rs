use std::{
    collections::HashSet,
    env,
    net::{IpAddr, SocketAddr},
    path::PathBuf,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

use aes_gcm::{
    Aes256Gcm, Nonce,
    aead::{Aead, KeyInit},
};
use argon2::{
    Argon2,
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng},
};
use axum::{
    Json, Router,
    extract::{Path, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::RngCore;
use reqwest::{Client, Url, redirect::Policy};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{
    SqlitePool,
    sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions},
};
use tracing::{error, info, warn};

const SESSION_SECONDS: i64 = 60 * 60 * 24 * 7;
const MAX_FAVICON_BYTES: usize = 64 * 1024;
const MAX_WEBSITE_HTML_BYTES: usize = 512 * 1024;
const MAX_UNIVERSITY_TOKEN_BYTES: usize = 16 * 1024;
#[derive(Clone)]
struct AppState {
    pool: SqlitePool,
    dummy_password_hash: String,
    secure_cookie: bool,
    http_client: Client,
    jwt_cipher: Option<Arc<Aes256Gcm>>,
}

#[derive(Deserialize)]
struct SaveCourseRequest {
    name: String,
    color: String,
}

#[derive(Serialize)]
struct Course {
    id: String,
    name: String,
    color: String,
    created_at: i64,
}

#[derive(Serialize)]
struct CoursesResponse {
    courses: Vec<Course>,
}

#[derive(Serialize)]
struct CourseResponse {
    course: Course,
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    message: &'static str,
}

impl ApiError {
    fn new(status: StatusCode, message: &'static str) -> Self {
        Self { status, message }
    }

    fn internal(error: impl std::fmt::Display) -> Self {
        error!("internal request error: {error}");
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "An internal server error occurred.",
        )
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

#[derive(Deserialize)]
struct RegisterRequest {
    username: String,
    email: String,
    password: String,
}

#[derive(Deserialize)]
struct LoginRequest {
    email: String,
    password: String,
}

#[derive(Serialize)]
struct User {
    id: String,
    username: String,
    email: String,
}

#[derive(Serialize)]
struct UserResponse {
    user: User,
}

#[derive(Serialize)]
struct OptionalUserResponse {
    user: Option<User>,
}

#[derive(Deserialize)]
struct CreateShortcutRequest {
    name: String,
    url: String,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct Shortcut {
    id: String,
    name: String,
    url: String,
    icon_data: Option<String>,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct ShortcutsResponse {
    shortcuts: Vec<Shortcut>,
}

#[derive(Serialize)]
struct ShortcutResponse {
    shortcut: Shortcut,
}

#[derive(Deserialize)]
struct SaveNoteRequest {
    title: String,
    content: String,
    pinned: bool,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct Note {
    id: String,
    title: String,
    content: String,
    pinned: bool,
    updated_at: i64,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct NotesResponse {
    notes: Vec<Note>,
}

#[derive(Serialize)]
struct NoteResponse {
    note: Note,
}

#[derive(Deserialize)]
struct CreateTaskRequest {
    text: String,
}

#[derive(Deserialize)]
struct UpdateTaskRequest {
    completed: bool,
}

#[derive(Serialize)]
struct Task {
    id: String,
    text: String,
    completed: bool,
    created_at: i64,
}

#[derive(Serialize)]
struct TasksResponse {
    tasks: Vec<Task>,
}

#[derive(Serialize)]
struct TaskResponse {
    task: Task,
}

#[derive(Deserialize)]
struct SaveTimeEntryRequest {
    started_at: i64,
    ended_at: Option<i64>,
    topic_id: Option<String>,
}

#[derive(Serialize)]
struct TimeEntry {
    id: String,
    started_at: i64,
    ended_at: Option<i64>,
    topic_id: Option<String>,
}

#[derive(Deserialize)]
struct SaveTimeTopicRequest {
    name: String,
}

#[derive(Serialize, sqlx::FromRow)]
struct TimeTopic {
    id: String,
    name: String,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct TimeTopicsResponse {
    topics: Vec<TimeTopic>,
}

#[derive(Serialize)]
struct TimeTopicResponse {
    topic: TimeTopic,
}

#[derive(Deserialize)]
struct SaveTimeGoalRequest {
    from_date: String,
    topic_id: Option<String>,
    period: String,
    minutes: i64,
    #[serde(default)]
    name: String,
}

#[derive(Deserialize)]
struct CloseTimeGoalRequest {
    closed_on: Option<String>,
}

#[derive(Serialize)]
struct TimeGoalVersion {
    from_date: String,
    topic_id: Option<String>,
    period: String,
    minutes: i64,
    name: String,
    closed_on: Option<String>,
}

#[derive(Serialize)]
struct TimeGoal {
    id: String,
    versions: Vec<TimeGoalVersion>,
}

#[derive(Serialize)]
struct TimeGoalsResponse {
    goals: Vec<TimeGoal>,
}

#[derive(Serialize)]
struct TimeGoalResponse {
    goal: TimeGoal,
}

#[derive(Serialize)]
struct TimeEntriesResponse {
    entries: Vec<TimeEntry>,
}

#[derive(Serialize)]
struct TimeEntryResponse {
    entry: TimeEntry,
}

// grade is hundredths of a point out of 20, None until known.
#[derive(Deserialize)]
struct SaveGradeRequest {
    course_id: Option<String>,
    name: String,
    grade: Option<i64>,
    grade_date: Option<String>,
}

#[derive(Serialize, sqlx::FromRow)]
struct Grade {
    id: String,
    course_id: Option<String>,
    name: String,
    grade: Option<i64>,
    grade_date: Option<String>,
}

#[derive(Serialize)]
struct GradesResponse {
    grades: Vec<Grade>,
}

#[derive(Serialize)]
struct GradeResponse {
    grade: Grade,
}

#[derive(Deserialize)]
struct SaveCalendarEventRequest {
    title: String,
    description: String,
    color: String,
    event_type: String,
    schedule: String,
    event_date: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    weekdays: Vec<u8>,
    start_time: Option<String>,
    end_time: Option<String>,
    reminder_days: u8,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct CalendarEvent {
    id: String,
    title: String,
    description: String,
    color: String,
    event_type: String,
    schedule: String,
    event_date: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    weekdays: Vec<u8>,
    start_time: Option<String>,
    end_time: Option<String>,
    reminder_days: u8,
    course_id: Option<String>,
}

#[derive(Serialize)]
struct CalendarEventsResponse {
    events: Vec<CalendarEvent>,
}

#[derive(Serialize)]
struct CalendarEventResponse {
    event: CalendarEvent,
}

struct ValidatedCalendarEvent {
    title: String,
    description: String,
    color: String,
    event_type: String,
    schedule: String,
    event_date: Option<String>,
    start_date: Option<String>,
    end_date: Option<String>,
    weekdays: Vec<u8>,
    start_time: Option<String>,
    end_time: Option<String>,
    reminder_days: u8,
    course_id: Option<String>,
}

#[derive(Deserialize)]
struct SaveUniversityTokenRequest {
    token: String,
}

#[derive(Serialize)]
struct UniversityTokenStatus {
    enabled: bool,
    saved: bool,
    updated_at: Option<i64>,
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    match dotenvy::dotenv() {
        Ok(_) => {}
        Err(dotenvy::Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(error.into()),
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            env::var("RUST_LOG")
                .unwrap_or_else(|_| "studyspace_backend=info,tower_http=info".into()),
        )
        .init();

    let data_dir = env::var_os("STUDYSPACE_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("data"));
    std::fs::create_dir_all(&data_dir)?;
    let database_path = data_dir.join("studyspace.sqlite");
    let options = SqliteConnectOptions::new()
        .filename(database_path)
        .create_if_missing(true)
        .foreign_keys(true)
        .journal_mode(SqliteJournalMode::Wal);
    let pool = SqlitePoolOptions::new()
        .max_connections(5)
        .connect_with(options)
        .await?;

    sqlx::query(
        "CREATE TABLE IF NOT EXISTS users (
            id TEXT PRIMARY KEY NOT NULL,
            username TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            created_at INTEGER NOT NULL
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS courses (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            color TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            UNIQUE(user_id, name)
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS tasks (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            text TEXT NOT NULL,
            completed INTEGER NOT NULL DEFAULT 0,
            created_at INTEGER NOT NULL
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS time_topics (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name TEXT NOT NULL COLLATE NOCASE,
            UNIQUE(user_id, name)
        )",
    )
    .execute(&pool)
    .await?;
    // Each row is one version of a goal, valid from from_date until the next version,
    // so changing a goal does not rewrite the results of past periods.
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS time_goals (
            goal_id TEXT NOT NULL,
            from_date TEXT NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            topic_id TEXT REFERENCES time_topics(id) ON DELETE CASCADE,
            period TEXT NOT NULL,
            minutes INTEGER NOT NULL,
            name TEXT NOT NULL DEFAULT '',
            closed_on TEXT,
            PRIMARY KEY (goal_id, from_date)
        )",
    )
    .execute(&pool)
    .await?;
    link_course_topics(&pool).await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS grades (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
            name TEXT NOT NULL,
            grade INTEGER,
            grade_date TEXT
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS grades_user ON grades(user_id, grade_date)")
        .execute(&pool)
        .await?;
    for (column, definition) in [("name", "TEXT NOT NULL DEFAULT ''"), ("closed_on", "TEXT")] {
        let exists: i64 = sqlx::query_scalar(
            "SELECT COUNT(*) FROM pragma_table_info('time_goals') WHERE name = ?",
        )
        .bind(column)
        .fetch_one(&pool)
        .await?;
        if exists == 0 {
            sqlx::query(&format!(
                "ALTER TABLE time_goals ADD COLUMN {column} {definition}"
            ))
            .execute(&pool)
            .await?;
        }
    }
    sqlx::query("CREATE INDEX IF NOT EXISTS time_goals_user ON time_goals(user_id)")
        .execute(&pool)
        .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS time_entries (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            topic_id TEXT REFERENCES time_topics(id) ON DELETE SET NULL,
            started_at INTEGER NOT NULL,
            ended_at INTEGER
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE INDEX IF NOT EXISTS time_entries_user_started_at ON time_entries(user_id, started_at DESC)",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS university_tokens (
            user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            nonce TEXT NOT NULL,
            ciphertext TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS sessions (
            token_hash TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query("CREATE INDEX IF NOT EXISTS sessions_expires_at ON sessions(expires_at)")
        .execute(&pool)
        .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS shortcuts (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
            name TEXT NOT NULL,
            url TEXT NOT NULL,
            icon_data TEXT,
            created_at INTEGER NOT NULL,
            UNIQUE(user_id, url)
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS notes (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
            title TEXT NOT NULL,
            content TEXT NOT NULL,
            pinned INTEGER NOT NULL DEFAULT 0,
            updated_at INTEGER NOT NULL
        )",
    )
    .execute(&pool)
    .await?;
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS calendar_events (
            id TEXT PRIMARY KEY NOT NULL,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            course_id TEXT REFERENCES courses(id) ON DELETE SET NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            color TEXT NOT NULL,
            event_type TEXT NOT NULL,
            schedule TEXT NOT NULL,
            event_date TEXT,
            start_date TEXT,
            end_date TEXT,
            weekdays TEXT NOT NULL,
            start_time TEXT,
            end_time TEXT,
            reminder_days INTEGER NOT NULL DEFAULT 0
        )",
    )
    .execute(&pool)
    .await?;
    for table in ["shortcuts", "notes", "calendar_events"] {
        ensure_course_column(&pool, table).await?;
    }
    ensure_reference_column(&pool, "time_entries", "topic_id", "time_topics").await?;

    let dummy_password_hash = hash_password("not-a-real-user-password")
        .await
        .map_err(|error| std::io::Error::other(error.to_string()))?;
    let secure_cookie = env::var("COOKIE_SECURE")
        .map(|value| value.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let http_client = Client::builder()
        .redirect(Policy::none())
        .connect_timeout(std::time::Duration::from_secs(2))
        .timeout(std::time::Duration::from_secs(4))
        .no_proxy()
        .build()?;
    let jwt_cipher = match env::var("JWT_ENCRYPTION_KEY") {
        Ok(value) => {
            let key = parse_encryption_key(&value)
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            let cipher = Aes256Gcm::new_from_slice(&key)
                .map_err(|error| std::io::Error::other(error.to_string()))?;
            Some(Arc::new(cipher))
        }
        Err(env::VarError::NotPresent) => None,
        Err(error) => return Err(std::io::Error::other(error.to_string()).into()),
    };
    let state = AppState {
        pool,
        dummy_password_hash,
        secure_cookie,
        http_client,
        jwt_cipher,
    };
    let app = Router::new()
        .route("/api/auth/register", post(register))
        .route("/api/auth/login", post(login))
        .route("/api/auth/logout", post(logout))
        .route("/api/auth/me", get(current_user))
        .route("/api/courses", get(list_courses).post(create_course))
        .route(
            "/api/courses/{id}",
            axum::routing::put(update_course).delete(delete_course),
        )
        .route("/api/shortcuts", get(list_shortcuts).post(create_shortcut))
        .route(
            "/api/shortcuts/{id}",
            axum::routing::put(update_shortcut).delete(delete_shortcut),
        )
        .route("/api/notes", get(list_notes).post(create_note))
        .route(
            "/api/notes/{id}",
            axum::routing::put(update_note).delete(delete_note),
        )
        .route("/api/tasks", get(list_tasks).post(create_task))
        .route(
            "/api/tasks/{id}",
            axum::routing::patch(update_task).delete(delete_task),
        )
        .route(
            "/api/time-topics",
            get(list_time_topics).post(create_time_topic),
        )
        .route(
            "/api/time-topics/{id}",
            axum::routing::put(update_time_topic).delete(delete_time_topic),
        )
        .route("/api/grades", get(list_grades).post(create_grade))
        .route(
            "/api/grades/{id}",
            axum::routing::put(update_grade).delete(delete_grade),
        )
        .route(
            "/api/time-goals",
            get(list_time_goals).post(create_time_goal),
        )
        .route(
            "/api/time-goals/{id}",
            axum::routing::put(update_time_goal).delete(delete_time_goal),
        )
        .route(
            "/api/time-goals/{id}/closed",
            axum::routing::put(close_time_goal),
        )
        .route(
            "/api/time-entries",
            get(list_time_entries).post(create_time_entry),
        )
        .route(
            "/api/time-entries/{id}",
            axum::routing::put(update_time_entry).delete(delete_time_entry),
        )
        .route(
            "/api/calendar/events",
            get(list_calendar_events).post(create_calendar_event),
        )
        .route(
            "/api/calendar/events/{id}",
            axum::routing::put(update_calendar_event).delete(delete_calendar_event),
        )
        .route(
            "/api/integrations/university/token",
            get(university_token_status)
                .put(save_university_token)
                .delete(delete_university_token),
        )
        .with_state(state);

    let address = env::var("BIND_ADDR").unwrap_or_else(|_| "127.0.0.1:3001".into());
    let address: SocketAddr = address.parse()?;
    let listener = tokio::net::TcpListener::bind(address).await?;
    info!("Studyspace backend listening on http://{address}");
    axum::serve(listener, app).await?;
    Ok(())
}

async fn ensure_course_column(pool: &SqlitePool, table: &str) -> Result<(), sqlx::Error> {
    ensure_reference_column(pool, table, "course_id", "courses").await
}

async fn ensure_reference_column(
    pool: &SqlitePool,
    table: &str,
    column: &str,
    target: &str,
) -> Result<(), sqlx::Error> {
    let columns: i64 = sqlx::query_scalar(&format!(
        "SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = '{column}'"
    ))
    .fetch_one(pool)
    .await?;
    if columns == 0 {
        sqlx::query(&format!(
            "ALTER TABLE {table} ADD COLUMN {column} TEXT REFERENCES {target}(id) ON DELETE SET NULL"
        ))
        .execute(pool)
        .await?;
    }
    Ok(())
}

/// Every course is also a topic; one that already has the course's name is reused.
async fn link_course_topics(pool: &SqlitePool) -> Result<(), sqlx::Error> {
    ensure_reference_column(pool, "time_topics", "course_id", "courses").await?;
    sqlx::query(
        "UPDATE time_topics SET course_id = (
            SELECT id FROM courses
            WHERE courses.user_id = time_topics.user_id AND time_topics.name = courses.name
            ORDER BY created_at, id LIMIT 1
        ) WHERE course_id IS NULL",
    )
    .execute(pool)
    .await?;
    sqlx::query(
        "INSERT OR IGNORE INTO time_topics (id, user_id, name, course_id)
         SELECT lower(hex(randomblob(32))), user_id, name, id FROM courses
         WHERE id NOT IN (SELECT course_id FROM time_topics WHERE course_id IS NOT NULL)",
    )
    .execute(pool)
    .await?;
    Ok(())
}

async fn list_courses(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let rows = sqlx::query_as::<_, (String, String, String, i64)>(
        "SELECT id, name, color, created_at FROM courses
         WHERE user_id = ? ORDER BY name COLLATE NOCASE, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let courses = rows
        .into_iter()
        .map(|(id, name, color, created_at)| Course {
            id,
            name,
            color,
            created_at,
        })
        .collect();
    let mut response = Json(CoursesResponse { courses }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

fn conflict_or_internal(error: sqlx::Error, message: &'static str) -> ApiError {
    match &error {
        sqlx::Error::Database(database) if database.is_unique_violation() => {
            ApiError::new(StatusCode::CONFLICT, message)
        }
        _ => ApiError::internal(error),
    }
}

async fn create_course(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveCourseRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let (name, color) = validate_course_fields(&request.name, &request.color)?;
    let id = random_token();
    let created_at = now()?;
    let duplicate = "A course with that name already exists.";
    let mut transaction = state.pool.begin().await.map_err(ApiError::internal)?;
    sqlx::query(
        "INSERT INTO courses (id, user_id, name, color, created_at)
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&user_id)
    .bind(name)
    .bind(color)
    .bind(created_at)
    .execute(&mut *transaction)
    .await
    .map_err(|error| conflict_or_internal(error, duplicate))?;
    // Every course is also a topic; one that already has its name is reused.
    let reused = sqlx::query(
        "UPDATE time_topics SET course_id = ?, name = ?
         WHERE user_id = ? AND name = ? AND course_id IS NULL",
    )
    .bind(&id)
    .bind(name)
    .bind(&user_id)
    .bind(name)
    .execute(&mut *transaction)
    .await
    .map_err(ApiError::internal)?;
    if reused.rows_affected() == 0 {
        sqlx::query("INSERT INTO time_topics (id, user_id, name, course_id) VALUES (?, ?, ?, ?)")
            .bind(random_token())
            .bind(&user_id)
            .bind(name)
            .bind(&id)
            .execute(&mut *transaction)
            .await
            .map_err(|error| conflict_or_internal(error, duplicate))?;
    }
    transaction.commit().await.map_err(ApiError::internal)?;
    let mut response = (
        StatusCode::CREATED,
        Json(CourseResponse {
            course: Course {
                id,
                name: name.to_owned(),
                color: color.to_owned(),
                created_at,
            },
        }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_course(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveCourseRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let (name, color) = validate_course_fields(&request.name, &request.color)?;
    let mut transaction = state.pool.begin().await.map_err(ApiError::internal)?;
    let result = sqlx::query("UPDATE courses SET name = ?, color = ? WHERE id = ? AND user_id = ?")
        .bind(name)
        .bind(color)
        .bind(&id)
        .bind(&user_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| conflict_or_internal(error, "A course with that name already exists."))?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Course not found."));
    }
    sqlx::query("UPDATE time_topics SET name = ? WHERE course_id = ? AND user_id = ?")
        .bind(name)
        .bind(&id)
        .bind(&user_id)
        .execute(&mut *transaction)
        .await
        .map_err(|error| conflict_or_internal(error, "A topic with that name already exists."))?;
    transaction.commit().await.map_err(ApiError::internal)?;
    let created_at: i64 =
        sqlx::query_scalar("SELECT created_at FROM courses WHERE id = ? AND user_id = ?")
            .bind(&id)
            .bind(&user_id)
            .fetch_one(&state.pool)
            .await
            .map_err(ApiError::internal)?;
    let mut response = Json(CourseResponse {
        course: Course {
            id,
            name: name.to_owned(),
            color: color.to_owned(),
            created_at,
        },
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_course(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM courses WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Course not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn validate_course_fields<'a>(
    name: &'a str,
    color: &'a str,
) -> Result<(&'a str, &'a str), ApiError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Course name must be between 1 and 64 characters.",
        ));
    }
    if !valid_color(color) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid course color.",
        ));
    }
    Ok((name, color))
}

async fn validate_course_ownership(
    pool: &SqlitePool,
    user_id: &str,
    course_id: Option<&str>,
) -> Result<(), ApiError> {
    let Some(course_id) = course_id else {
        return Ok(());
    };
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM courses WHERE id = ? AND user_id = ?)")
            .bind(course_id)
            .bind(user_id)
            .fetch_one(pool)
            .await
            .map_err(ApiError::internal)?;
    if !exists {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Course not found."));
    }
    Ok(())
}

async fn register(
    State(state): State<AppState>,
    request: Result<Json<RegisterRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let username = request.username.trim();
    let email = normalize_email(&request.email)?;
    validate_username(username)?;
    validate_password(&request.password)?;

    let existing: Option<String> = sqlx::query_scalar("SELECT id FROM users WHERE email = ?")
        .bind(&email)
        .fetch_optional(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if existing.is_some() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "An account with that email already exists.",
        ));
    }

    let id = random_token();
    let password_hash = hash_password(request.password)
        .await
        .map_err(ApiError::internal)?;
    let created_at = now()?;
    let result = sqlx::query(
        "INSERT INTO users (id, username, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(username)
    .bind(&email)
    .bind(&password_hash)
    .bind(created_at)
    .execute(&state.pool)
    .await;

    if let Err(error) = result {
        if let sqlx::Error::Database(database_error) = &error {
            if database_error.is_unique_violation() {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "An account with that email already exists.",
                ));
            }
        }
        return Err(ApiError::internal(error));
    }

    let user = User {
        id,
        username: username.to_owned(),
        email,
    };
    let token = create_session(&state, &user.id).await?;
    let mut response = (StatusCode::CREATED, Json(UserResponse { user })).into_response();
    set_session_cookie(&mut response, &token, state.secure_cookie)?;
    Ok(response)
}

async fn login(
    State(state): State<AppState>,
    request: Result<Json<LoginRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let email = normalize_email(&request.email)?;
    if request.password.is_empty() || request.password.chars().count() > 128 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Email or password is invalid.",
        ));
    }

    let row = sqlx::query_as::<_, (String, String, String, String)>(
        "SELECT id, username, email, password_hash FROM users WHERE email = ?",
    )
    .bind(&email)
    .fetch_optional(&state.pool)
    .await
    .map_err(ApiError::internal)?;

    let hash_to_check = row
        .as_ref()
        .map(|(_, _, _, password_hash)| password_hash.clone())
        .unwrap_or_else(|| state.dummy_password_hash.clone());
    let password = request.password;
    let verified = tokio::task::spawn_blocking(move || verify_password(&password, &hash_to_check))
        .await
        .map_err(ApiError::internal)?
        .map_err(ApiError::internal)?;
    let Some((id, username, email, _)) = row.filter(|_| verified) else {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Email or password is incorrect.",
        ));
    };

    let user = User {
        id,
        username,
        email,
    };
    let token = create_session(&state, &user.id).await?;
    let mut response = Json(UserResponse { user }).into_response();
    set_session_cookie(&mut response, &token, state.secure_cookie)?;
    Ok(response)
}

async fn current_user(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<OptionalUserResponse>, ApiError> {
    let Some(token) = session_token(&headers) else {
        return Ok(Json(OptionalUserResponse { user: None }));
    };
    let token_hash = hash_token(&token);
    let user = sqlx::query_as::<_, (String, String, String)>(
        "SELECT users.id, users.username, users.email
         FROM sessions JOIN users ON users.id = sessions.user_id
         WHERE sessions.token_hash = ? AND sessions.expires_at > ?",
    )
    .bind(token_hash)
    .bind(now()?)
    .fetch_optional(&state.pool)
    .await
    .map_err(ApiError::internal)?
    .map(|(id, username, email)| User {
        id,
        username,
        email,
    });
    Ok(Json(OptionalUserResponse { user }))
}

async fn logout(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, ApiError> {
    if let Some(token) = session_token(&headers) {
        sqlx::query("DELETE FROM sessions WHERE token_hash = ?")
            .bind(hash_token(&token))
            .execute(&state.pool)
            .await
            .map_err(ApiError::internal)?;
    }

    let mut response = StatusCode::NO_CONTENT.into_response();
    clear_session_cookie(&mut response, state.secure_cookie)?;
    Ok(response)
}

async fn list_shortcuts(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let rows = sqlx::query_as::<_, (String, String, String, Option<String>, Option<String>)>(
        "SELECT id, name, url, icon_data, course_id FROM shortcuts
         WHERE user_id = ? ORDER BY created_at, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let shortcuts = rows
        .into_iter()
        .map(|(id, name, url, icon_data, course_id)| Shortcut {
            id,
            name,
            url,
            icon_data,
            course_id,
        })
        .collect();
    let mut response = Json(ShortcutsResponse { shortcuts }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_shortcut(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<CreateShortcutRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let name = validate_shortcut_name(&request.name)?;
    let url = normalize_shortcut_url(&request.url)?;
    validate_course_ownership(&state.pool, &user_id, request.course_id.as_deref()).await?;
    let icon_data = match fetch_favicon(&state.http_client, &url).await {
        Ok(icon) => icon,
        Err(reason) => {
            warn!("Could not retrieve favicon for shortcut host: {reason}");
            None
        }
    };

    let id = random_token();
    let created_at = now()?;
    let result = sqlx::query(
        "INSERT INTO shortcuts (id, user_id, name, url, icon_data, created_at, course_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(name)
    .bind(&url)
    .bind(&icon_data)
    .bind(created_at)
    .bind(&request.course_id)
    .execute(&state.pool)
    .await;

    if let Err(error) = result {
        if let sqlx::Error::Database(database_error) = &error {
            if database_error.is_unique_violation() {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "That URL is already in your shortcuts.",
                ));
            }
        }
        return Err(ApiError::internal(error));
    }

    let mut response = (
        StatusCode::CREATED,
        Json(ShortcutResponse {
            shortcut: Shortcut {
                id,
                name: name.to_owned(),
                url,
                icon_data,
                course_id: request.course_id,
            },
        }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_shortcut(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<CreateShortcutRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let name = validate_shortcut_name(&request.name)?;
    let url = normalize_shortcut_url(&request.url)?;
    validate_course_ownership(&state.pool, &user_id, request.course_id.as_deref()).await?;
    let icon_data = match fetch_favicon(&state.http_client, &url).await {
        Ok(icon) => icon,
        Err(reason) => {
            warn!("Could not retrieve favicon for shortcut host: {reason}");
            None
        }
    };

    let result = match sqlx::query(
        "UPDATE shortcuts SET name = ?, url = ?, icon_data = ?, course_id = ?
         WHERE id = ? AND user_id = ?",
    )
    .bind(name)
    .bind(&url)
    .bind(&icon_data)
    .bind(&request.course_id)
    .bind(&id)
    .bind(&user_id)
    .execute(&state.pool)
    .await
    {
        Ok(result) => result,
        Err(error) => {
            if let sqlx::Error::Database(database_error) = &error {
                if database_error.is_unique_violation() {
                    return Err(ApiError::new(
                        StatusCode::CONFLICT,
                        "That URL is already in your shortcuts.",
                    ));
                }
            }
            return Err(ApiError::internal(error));
        }
    };
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Shortcut not found."));
    }

    let mut response = Json(ShortcutResponse {
        shortcut: Shortcut {
            id,
            name: name.to_owned(),
            url,
            icon_data,
            course_id: request.course_id,
        },
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_shortcut(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM shortcuts WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Shortcut not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn list_notes(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let rows = sqlx::query_as::<_, (String, String, String, bool, i64, Option<String>)>(
        "SELECT id, title, content, pinned, updated_at, course_id FROM notes
         WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let notes = rows
        .into_iter()
        .map(|(id, title, content, pinned, updated_at, course_id)| Note {
            id,
            title,
            content,
            pinned,
            updated_at,
            course_id,
        })
        .collect();
    let mut response = Json(NotesResponse { notes }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveNoteRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let (title, content) = validate_note_fields(&request.title, &request.content)?;
    validate_course_ownership(&state.pool, &user_id, request.course_id.as_deref()).await?;
    let id = random_token();
    let updated_at = now()?;
    sqlx::query(
        "INSERT INTO notes (id, user_id, title, content, pinned, updated_at, course_id)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(title)
    .bind(content)
    .bind(request.pinned)
    .bind(updated_at)
    .bind(&request.course_id)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;

    let mut response = (
        StatusCode::CREATED,
        Json(NoteResponse {
            note: Note {
                id,
                title: title.to_owned(),
                content: content.to_owned(),
                pinned: request.pinned,
                updated_at,
                course_id: request.course_id,
            },
        }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveNoteRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let (title, content) = validate_note_fields(&request.title, &request.content)?;
    validate_course_ownership(&state.pool, &user_id, request.course_id.as_deref()).await?;
    let updated_at = now()?;
    let result = sqlx::query(
        "UPDATE notes SET title = ?, content = ?, pinned = ?, updated_at = ?, course_id = ?
         WHERE id = ? AND user_id = ?",
    )
    .bind(title)
    .bind(content)
    .bind(request.pinned)
    .bind(updated_at)
    .bind(&request.course_id)
    .bind(&id)
    .bind(&user_id)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Note not found."));
    }

    let mut response = Json(NoteResponse {
        note: Note {
            id,
            title: title.to_owned(),
            content: content.to_owned(),
            pinned: request.pinned,
            updated_at,
            course_id: request.course_id,
        },
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_note(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM notes WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Note not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn validate_note_fields<'a>(
    title: &'a str,
    content: &'a str,
) -> Result<(&'a str, &'a str), ApiError> {
    let title = title.trim();
    if title.is_empty() || title.chars().count() > 120 || title.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Note title must be between 1 and 120 characters.",
        ));
    }
    if content.chars().count() > 50_000 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Note content must be 50,000 characters or fewer.",
        ));
    }
    Ok((title, content))
}

async fn list_tasks(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let rows = sqlx::query_as::<_, (String, String, bool, i64)>(
        "SELECT id, text, completed, created_at FROM tasks
         WHERE user_id = ? ORDER BY completed, created_at DESC, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let tasks = rows
        .into_iter()
        .map(|(id, text, completed, created_at)| Task {
            id,
            text,
            completed,
            created_at,
        })
        .collect();
    let mut response = Json(TasksResponse { tasks }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_task(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<CreateTaskRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let text = validate_task_text(&request.text)?;
    let id = random_token();
    let created_at = now()?;
    sqlx::query(
        "INSERT INTO tasks (id, user_id, text, completed, created_at)
         VALUES (?, ?, ?, 0, ?)",
    )
    .bind(&id)
    .bind(user_id)
    .bind(text)
    .bind(created_at)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;

    let mut response = (
        StatusCode::CREATED,
        Json(TaskResponse {
            task: Task {
                id,
                text: text.to_owned(),
                completed: false,
                created_at,
            },
        }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_task(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<UpdateTaskRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let result = sqlx::query("UPDATE tasks SET completed = ? WHERE id = ? AND user_id = ?")
        .bind(request.completed)
        .bind(&id)
        .bind(&user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Task not found."));
    }

    let task_data = sqlx::query_as::<_, (String, i64)>(
        "SELECT text, created_at FROM tasks WHERE id = ? AND user_id = ?",
    )
    .bind(&id)
    .bind(&user_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let Some((text, created_at)) = task_data else {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Task not found."));
    };
    let mut response = Json(TaskResponse {
        task: Task {
            id,
            text,
            completed: request.completed,
            created_at,
        },
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_task(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM tasks WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Task not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn validate_task_text(text: &str) -> Result<&str, ApiError> {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 300 || text.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Task must be between 1 and 300 characters.",
        ));
    }
    Ok(text)
}

async fn list_time_topics(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let topics = sqlx::query_as::<_, TimeTopic>(
        "SELECT id, name, course_id FROM time_topics WHERE user_id = ? ORDER BY name, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let mut response = Json(TimeTopicsResponse { topics }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_time_topic(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveTimeTopicRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let topic = TimeTopic {
        id: random_token(),
        name: validate_topic_name(&request.name)?.to_owned(),
        course_id: None,
    };
    let result = sqlx::query("INSERT INTO time_topics (id, user_id, name) VALUES (?, ?, ?)")
        .bind(&topic.id)
        .bind(user_id)
        .bind(&topic.name)
        .execute(&state.pool)
        .await;
    if let Err(error) = result {
        if let sqlx::Error::Database(database_error) = &error {
            if database_error.is_unique_violation() {
                return Err(ApiError::new(
                    StatusCode::CONFLICT,
                    "A topic with that name already exists.",
                ));
            }
        }
        return Err(ApiError::internal(error));
    }
    let mut response = (StatusCode::CREATED, Json(TimeTopicResponse { topic })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_time_topic(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveTimeTopicRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let topic = TimeTopic {
        id,
        name: validate_topic_name(&request.name)?.to_owned(),
        course_id: None,
    };
    require_editable_topic(&state.pool, &user_id, &topic.id).await?;
    let result = sqlx::query("UPDATE time_topics SET name = ? WHERE id = ? AND user_id = ?")
        .bind(&topic.name)
        .bind(&topic.id)
        .bind(user_id)
        .execute(&state.pool)
        .await;
    let result = match result {
        Ok(result) => result,
        Err(sqlx::Error::Database(error)) if error.is_unique_violation() => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "A topic with that name already exists.",
            ));
        }
        Err(error) => return Err(ApiError::internal(error)),
    };
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Topic not found."));
    }
    let mut response = Json(TimeTopicResponse { topic }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_time_topic(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    require_editable_topic(&state.pool, &user_id, &id).await?;
    let result = sqlx::query("DELETE FROM time_topics WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Topic not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

async fn require_editable_topic(
    pool: &SqlitePool,
    user_id: &str,
    id: &str,
) -> Result<(), ApiError> {
    let course_id: Option<Option<String>> =
        sqlx::query_scalar("SELECT course_id FROM time_topics WHERE id = ? AND user_id = ?")
            .bind(id)
            .bind(user_id)
            .fetch_optional(pool)
            .await
            .map_err(ApiError::internal)?;
    match course_id {
        None => Err(ApiError::new(StatusCode::NOT_FOUND, "Topic not found.")),
        Some(Some(_)) => Err(ApiError::new(
            StatusCode::CONFLICT,
            "This topic belongs to a course.",
        )),
        Some(None) => Ok(()),
    }
}

fn validate_topic_name(name: &str) -> Result<&str, ApiError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Topic name must be between 1 and 64 characters.",
        ));
    }
    Ok(name)
}

async fn validate_topic_ownership(
    pool: &SqlitePool,
    user_id: &str,
    topic_id: Option<&str>,
) -> Result<(), ApiError> {
    let Some(topic_id) = topic_id else {
        return Ok(());
    };
    let exists: bool =
        sqlx::query_scalar("SELECT EXISTS(SELECT 1 FROM time_topics WHERE id = ? AND user_id = ?)")
            .bind(topic_id)
            .bind(user_id)
            .fetch_one(pool)
            .await
            .map_err(ApiError::internal)?;
    if !exists {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Topic not found."));
    }
    Ok(())
}

type TimeGoalRow = (
    String,
    String,
    Option<String>,
    String,
    i64,
    String,
    Option<String>,
);

async fn time_goals(
    pool: &SqlitePool,
    user_id: &str,
    goal_id: Option<&str>,
) -> Result<Vec<TimeGoal>, ApiError> {
    let rows = sqlx::query_as::<_, TimeGoalRow>(
        "SELECT goal_id, from_date, topic_id, period, minutes, name, closed_on FROM time_goals
         WHERE user_id = ?1 AND (?2 IS NULL OR goal_id = ?2) ORDER BY goal_id, from_date",
    )
    .bind(user_id)
    .bind(goal_id)
    .fetch_all(pool)
    .await
    .map_err(ApiError::internal)?;
    let mut goals: Vec<TimeGoal> = Vec::new();
    for (id, from_date, topic_id, period, minutes, name, closed_on) in rows {
        let version = TimeGoalVersion {
            from_date,
            topic_id,
            period,
            minutes,
            name,
            closed_on,
        };
        match goals.last_mut() {
            Some(goal) if goal.id == id => goal.versions.push(version),
            _ => goals.push(TimeGoal {
                id,
                versions: vec![version],
            }),
        }
    }
    Ok(goals)
}

async fn list_time_goals(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let goals = time_goals(&state.pool, &user_id, None).await?;
    let mut response = Json(TimeGoalsResponse { goals }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_time_goal(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveTimeGoalRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    save_time_goal(&state, &user_id, None, request).await
}

async fn update_time_goal(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveTimeGoalRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    save_time_goal(&state, &user_id, Some(id), request).await
}

async fn save_time_goal(
    state: &AppState,
    user_id: &str,
    existing_id: Option<String>,
    request: SaveTimeGoalRequest,
) -> Result<Response, ApiError> {
    validate_time_goal(&request)?;
    validate_topic_ownership(&state.pool, user_id, request.topic_id.as_deref()).await?;
    let (goal_id, status) = match existing_id {
        Some(id) => {
            if time_goals(&state.pool, user_id, Some(&id))
                .await?
                .is_empty()
            {
                return Err(ApiError::new(StatusCode::NOT_FOUND, "Goal not found."));
            }
            (id, StatusCode::OK)
        }
        None => (random_token(), StatusCode::CREATED),
    };
    // A new version replaces any version that starts on or after it.
    let mut transaction = state.pool.begin().await.map_err(ApiError::internal)?;
    sqlx::query("DELETE FROM time_goals WHERE goal_id = ? AND user_id = ? AND from_date >= ?")
        .bind(&goal_id)
        .bind(user_id)
        .bind(&request.from_date)
        .execute(&mut *transaction)
        .await
        .map_err(ApiError::internal)?;
    sqlx::query(
        "INSERT INTO time_goals (goal_id, from_date, user_id, topic_id, period, minutes, name)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&goal_id)
    .bind(&request.from_date)
    .bind(user_id)
    .bind(&request.topic_id)
    .bind(&request.period)
    .bind(request.minutes)
    .bind(request.name.trim())
    .execute(&mut *transaction)
    .await
    .map_err(ApiError::internal)?;
    transaction.commit().await.map_err(ApiError::internal)?;
    let goal = time_goals(&state.pool, user_id, Some(&goal_id))
        .await?
        .pop()
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Goal not found."))?;
    let mut response = (status, Json(TimeGoalResponse { goal })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn close_time_goal(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<CloseTimeGoalRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    if let Some(date) = &request.closed_on {
        if !valid_calendar_date(date) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Goal closing date is invalid.",
            ));
        }
    }
    sqlx::query(
        "UPDATE time_goals SET closed_on = ? WHERE goal_id = ? AND user_id = ?
         AND from_date = (SELECT MAX(from_date) FROM time_goals WHERE goal_id = ?)",
    )
    .bind(&request.closed_on)
    .bind(&id)
    .bind(&user_id)
    .bind(&id)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let goal = time_goals(&state.pool, &user_id, Some(&id))
        .await?
        .pop()
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Goal not found."))?;
    let mut response = Json(TimeGoalResponse { goal }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_time_goal(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM time_goals WHERE goal_id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Goal not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn validate_time_goal(goal: &SaveTimeGoalRequest) -> Result<(), ApiError> {
    let error = |message| Err(ApiError::new(StatusCode::BAD_REQUEST, message));
    let maximum = match goal.period.as_str() {
        "total" => 6_000_000,
        "daily" => 1_440,
        "weekly" => 10_080,
        "monthly" => 44_640,
        _ => return error("Choose a supported goal period."),
    };
    if goal.minutes < 1 {
        return error("Enter a goal above zero.");
    }
    if goal.minutes > maximum {
        return error("The goal is longer than its period.");
    }
    if !valid_calendar_date(&goal.from_date) {
        return error("Goal start date is invalid.");
    }
    let name = goal.name.trim();
    if name.chars().count() > 64 || name.chars().any(char::is_control) {
        return error("Goal name must be 64 characters or fewer.");
    }
    Ok(())
}

async fn list_grades(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let grades = sqlx::query_as::<_, Grade>(
        "SELECT id, course_id, name, grade, grade_date FROM grades
         WHERE user_id = ? ORDER BY grade_date IS NULL, grade_date, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let mut response = Json(GradesResponse { grades }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_grade(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveGradeRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    save_grade(state, headers, None, request).await
}

async fn update_grade(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveGradeRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    save_grade(state, headers, Some(id), request).await
}

async fn save_grade(
    state: AppState,
    headers: HeaderMap,
    existing_id: Option<String>,
    request: Result<Json<SaveGradeRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let name = validate_grade(&request)?.to_owned();
    validate_course_ownership(&state.pool, &user_id, request.course_id.as_deref()).await?;
    let (query, status) = if existing_id.is_some() {
        (
            "UPDATE grades SET course_id = ?, name = ?, grade = ?, grade_date = ?
             WHERE id = ? AND user_id = ?",
            StatusCode::OK,
        )
    } else {
        (
            "INSERT INTO grades (course_id, name, grade, grade_date, id, user_id)
             VALUES (?, ?, ?, ?, ?, ?)",
            StatusCode::CREATED,
        )
    };
    let grade = Grade {
        id: existing_id.unwrap_or_else(random_token),
        course_id: request.course_id,
        name,
        grade: request.grade,
        grade_date: request.grade_date,
    };
    let result = sqlx::query(query)
        .bind(&grade.course_id)
        .bind(&grade.name)
        .bind(grade.grade)
        .bind(&grade.grade_date)
        .bind(&grade.id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Grade not found."));
    }
    let mut response = (status, Json(GradeResponse { grade })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_grade(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM grades WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(StatusCode::NOT_FOUND, "Grade not found."));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn validate_grade(grade: &SaveGradeRequest) -> Result<&str, ApiError> {
    let error = |message| Err(ApiError::new(StatusCode::BAD_REQUEST, message));
    let name = grade.name.trim();
    if name.chars().count() > 120 || name.chars().any(char::is_control) {
        return error("Grade name must be 120 characters or fewer.");
    }
    if grade
        .grade
        .is_some_and(|value| !(0..=2_000).contains(&value))
    {
        return error("Grade must be between 0 and 20.");
    }
    if let Some(date) = &grade.grade_date {
        if !valid_calendar_date(date) {
            return error("Enter a valid grade date.");
        }
    }
    Ok(name)
}

async fn list_time_entries(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let entries = sqlx::query_as::<_, (String, i64, Option<i64>, Option<String>)>(
        "SELECT id, started_at, ended_at, topic_id FROM time_entries
         WHERE user_id = ? ORDER BY started_at DESC, id",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?
    .into_iter()
    .map(|(id, started_at, ended_at, topic_id)| TimeEntry {
        id,
        started_at,
        ended_at,
        topic_id,
    })
    .collect();
    let mut response = Json(TimeEntriesResponse { entries }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_time_entry(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveTimeEntryRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    validate_time_entry(&request)?;
    validate_topic_ownership(&state.pool, &user_id, request.topic_id.as_deref()).await?;
    let entry = TimeEntry {
        id: random_token(),
        started_at: request.started_at,
        ended_at: request.ended_at,
        topic_id: request.topic_id,
    };
    sqlx::query("INSERT INTO time_entries (id, user_id, started_at, ended_at, topic_id) VALUES (?, ?, ?, ?, ?)")
        .bind(&entry.id)
        .bind(user_id)
        .bind(entry.started_at)
        .bind(entry.ended_at)
        .bind(&entry.topic_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    let mut response = (StatusCode::CREATED, Json(TimeEntryResponse { entry })).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_time_entry(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveTimeEntryRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    validate_time_entry(&request)?;
    validate_topic_ownership(&state.pool, &user_id, request.topic_id.as_deref()).await?;
    let entry = TimeEntry {
        id,
        started_at: request.started_at,
        ended_at: request.ended_at,
        topic_id: request.topic_id,
    };
    let result = sqlx::query(
        "UPDATE time_entries SET started_at = ?, ended_at = ?, topic_id = ? WHERE id = ? AND user_id = ?",
    )
    .bind(entry.started_at)
    .bind(entry.ended_at)
    .bind(&entry.topic_id)
    .bind(&entry.id)
    .bind(user_id)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "Time entry not found.",
        ));
    }
    let mut response = Json(TimeEntryResponse { entry }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_time_entry(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM time_entries WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "Time entry not found.",
        ));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn validate_time_entry(entry: &SaveTimeEntryRequest) -> Result<(), ApiError> {
    // Unix seconds, up to 9999-12-31T23:59:59Z.
    let valid = 0..=253_402_300_799;
    if !valid.contains(&entry.started_at) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid start time.",
        ));
    }
    if let Some(ended_at) = entry.ended_at {
        if !valid.contains(&ended_at) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Enter a valid end time.",
            ));
        }
        if ended_at < entry.started_at {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "End time cannot be before the start time.",
            ));
        }
    }
    Ok(())
}

type CalendarEventRow = (
    String,
    String,
    String,
    String,
    String,
    String,
    Option<String>,
    Option<String>,
    Option<String>,
    String,
    Option<String>,
    Option<String>,
    i64,
    Option<String>,
);

fn calendar_event_from_row(row: CalendarEventRow) -> Result<CalendarEvent, ApiError> {
    let (
        id,
        title,
        description,
        color,
        event_type,
        schedule,
        event_date,
        start_date,
        end_date,
        weekdays,
        start_time,
        end_time,
        reminder_days,
        course_id,
    ) = row;
    let weekdays = serde_json::from_str(&weekdays).map_err(ApiError::internal)?;
    let reminder_days = u8::try_from(reminder_days).map_err(ApiError::internal)?;
    Ok(CalendarEvent {
        id,
        title,
        description,
        color,
        event_type,
        schedule,
        event_date,
        start_date,
        end_date,
        weekdays,
        start_time,
        end_time,
        reminder_days,
        course_id,
    })
}

async fn list_calendar_events(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let rows = sqlx::query_as::<_, CalendarEventRow>(
        "SELECT id, title, description, color, event_type, schedule, event_date,
                start_date, end_date, weekdays, start_time, end_time, reminder_days, course_id
         FROM calendar_events WHERE user_id = ? ORDER BY COALESCE(event_date, start_date), title",
    )
    .bind(user_id)
    .fetch_all(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    let events = rows
        .into_iter()
        .map(calendar_event_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    let mut response = Json(CalendarEventsResponse { events }).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn create_calendar_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveCalendarEventRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let event = validate_calendar_event(request)?;
    validate_course_ownership(&state.pool, &user_id, event.course_id.as_deref()).await?;
    let id = random_token();
    save_calendar_event(&state, &user_id, &id, &event).await?;
    let mut response = (
        StatusCode::CREATED,
        Json(CalendarEventResponse {
            event: calendar_event_from_validated(id, event),
        }),
    )
        .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn update_calendar_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    request: Result<Json<SaveCalendarEventRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let event = validate_calendar_event(request)?;
    validate_course_ownership(&state.pool, &user_id, event.course_id.as_deref()).await?;
    let result = sqlx::query(
        "UPDATE calendar_events SET title = ?, description = ?, color = ?, event_type = ?,
         schedule = ?, event_date = ?, start_date = ?, end_date = ?, weekdays = ?,
         start_time = ?, end_time = ?, reminder_days = ?, course_id = ?
         WHERE id = ? AND user_id = ?",
    )
    .bind(&event.title)
    .bind(&event.description)
    .bind(&event.color)
    .bind(&event.event_type)
    .bind(&event.schedule)
    .bind(&event.event_date)
    .bind(&event.start_date)
    .bind(&event.end_date)
    .bind(serde_json::to_string(&event.weekdays).map_err(ApiError::internal)?)
    .bind(&event.start_time)
    .bind(&event.end_time)
    .bind(event.reminder_days)
    .bind(&event.course_id)
    .bind(&id)
    .bind(&user_id)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "Calendar event not found.",
        ));
    }

    let mut response = Json(CalendarEventResponse {
        event: calendar_event_from_validated(id, event),
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn save_calendar_event(
    state: &AppState,
    user_id: &str,
    id: &str,
    event: &ValidatedCalendarEvent,
) -> Result<(), ApiError> {
    sqlx::query(
        "INSERT INTO calendar_events
         (id, user_id, title, description, color, event_type, schedule, event_date,
          start_date, end_date, weekdays, start_time, end_time, reminder_days, course_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(user_id)
    .bind(&event.title)
    .bind(&event.description)
    .bind(&event.color)
    .bind(&event.event_type)
    .bind(&event.schedule)
    .bind(&event.event_date)
    .bind(&event.start_date)
    .bind(&event.end_date)
    .bind(serde_json::to_string(&event.weekdays).map_err(ApiError::internal)?)
    .bind(&event.start_time)
    .bind(&event.end_time)
    .bind(event.reminder_days)
    .bind(&event.course_id)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;
    Ok(())
}

async fn delete_calendar_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let result = sqlx::query("DELETE FROM calendar_events WHERE id = ? AND user_id = ?")
        .bind(id)
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    if result.rows_affected() == 0 {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "Calendar event not found.",
        ));
    }
    Ok(StatusCode::NO_CONTENT.into_response())
}

fn calendar_event_from_validated(id: String, event: ValidatedCalendarEvent) -> CalendarEvent {
    CalendarEvent {
        id,
        title: event.title,
        description: event.description,
        color: event.color,
        event_type: event.event_type,
        schedule: event.schedule,
        event_date: event.event_date,
        start_date: event.start_date,
        end_date: event.end_date,
        weekdays: event.weekdays,
        start_time: event.start_time,
        end_time: event.end_time,
        reminder_days: event.reminder_days,
        course_id: event.course_id,
    }
}

fn validate_calendar_event(
    request: SaveCalendarEventRequest,
) -> Result<ValidatedCalendarEvent, ApiError> {
    let title = request.title.trim();
    if title.is_empty() || title.chars().count() > 120 || title.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Calendar title must be between 1 and 120 characters.",
        ));
    }
    if request.description.chars().count() > 4000 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Calendar description must be 4,000 characters or fewer.",
        ));
    }
    if !valid_color(&request.color) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid calendar color.",
        ));
    }
    if !matches!(request.event_type.as_str(), "event" | "class") {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Calendar item type must be event or class.",
        ));
    }
    if !matches!(request.schedule.as_str(), "once" | "weekly")
        || (request.event_type == "event" && request.schedule != "once")
        || (request.event_type == "class" && request.schedule != "weekly")
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Events must be one-day items and classes must repeat weekly.",
        ));
    }
    if request.reminder_days > 30 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Calendar reminders can be set up to 30 days before.",
        ));
    }
    let (event_date, start_date, end_date, weekdays) = if request.schedule == "once" {
        let Some(event_date) = request.event_date.filter(|date| valid_calendar_date(date)) else {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Choose a valid date for this event.",
            ));
        };
        (Some(event_date), None, None, Vec::new())
    } else {
        let Some(start_date) = request.start_date.filter(|date| valid_calendar_date(date)) else {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Choose a valid class start date.",
            ));
        };
        let Some(end_date) = request.end_date.filter(|date| valid_calendar_date(date)) else {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Choose a valid class end date.",
            ));
        };
        if end_date < start_date {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Class end date must be on or after its start date.",
            ));
        }
        let mut weekdays = request.weekdays;
        weekdays.sort_unstable();
        weekdays.dedup();
        if weekdays.is_empty() || weekdays.iter().any(|day| !(1..=7).contains(day)) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Choose at least one valid weekday for this class.",
            ));
        }
        (None, Some(start_date), Some(end_date), weekdays)
    };
    let start_time = normalize_calendar_time(request.start_time)?;
    let end_time = normalize_calendar_time(request.end_time)?;
    if start_time.is_some() != end_time.is_some()
        || start_time
            .as_ref()
            .zip(end_time.as_ref())
            .is_some_and(|(start, end)| start >= end)
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Provide a valid start and end time, with the end later than the start.",
        ));
    }

    Ok(ValidatedCalendarEvent {
        title: title.to_owned(),
        description: request.description,
        color: request.color,
        event_type: request.event_type,
        schedule: request.schedule,
        event_date,
        start_date,
        end_date,
        weekdays,
        start_time,
        end_time,
        reminder_days: request.reminder_days,
        course_id: request.course_id,
    })
}

fn normalize_calendar_time(time: Option<String>) -> Result<Option<String>, ApiError> {
    let Some(time) = time.filter(|time| !time.is_empty()) else {
        return Ok(None);
    };
    let mut parts = time.split(':');
    let valid = match (parts.next(), parts.next(), parts.next()) {
        (Some(hour), Some(minute), None) => {
            hour.len() == 2
                && minute.len() == 2
                && hour.parse::<u8>().is_ok_and(|value| value <= 23)
                && minute.parse::<u8>().is_ok_and(|value| value <= 59)
        }
        _ => false,
    };
    if !valid {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid calendar time.",
        ));
    }
    Ok(Some(time))
}

fn valid_color(color: &str) -> bool {
    color.len() == 7
        && color.starts_with('#')
        && color.bytes().skip(1).all(|byte| byte.is_ascii_hexdigit())
}

fn valid_calendar_date(date: &str) -> bool {
    let mut parts = date.split('-');
    let (Some(year), Some(month), Some(day), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    if year.len() != 4
        || month.len() != 2
        || day.len() != 2
        || !year.bytes().all(|byte| byte.is_ascii_digit())
        || !month.bytes().all(|byte| byte.is_ascii_digit())
        || !day.bytes().all(|byte| byte.is_ascii_digit())
    {
        return false;
    }
    let (Ok(year), Ok(month), Ok(day)) =
        (year.parse::<u16>(), month.parse::<u8>(), day.parse::<u8>())
    else {
        return false;
    };
    let days_in_month = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if year % 400 == 0 || (year % 4 == 0 && year % 100 != 0) => 29,
        2 => 28,
        _ => return false,
    };
    year > 0 && day >= 1 && day <= days_in_month
}

async fn authenticated_user_id(state: &AppState, headers: &HeaderMap) -> Result<String, ApiError> {
    let Some(token) = session_token(headers) else {
        return Err(ApiError::new(
            StatusCode::UNAUTHORIZED,
            "Log in to manage your workspace.",
        ));
    };
    let user_id: Option<String> =
        sqlx::query_scalar("SELECT user_id FROM sessions WHERE token_hash = ? AND expires_at > ?")
            .bind(hash_token(&token))
            .bind(now()?)
            .fetch_optional(&state.pool)
            .await
            .map_err(ApiError::internal)?;
    user_id
        .ok_or_else(|| ApiError::new(StatusCode::UNAUTHORIZED, "Log in to manage your workspace."))
}

async fn university_token_status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let updated_at: Option<i64> =
        sqlx::query_scalar("SELECT updated_at FROM university_tokens WHERE user_id = ?")
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await
            .map_err(ApiError::internal)?;
    let mut response = Json(UniversityTokenStatus {
        enabled: state.jwt_cipher.is_some(),
        saved: updated_at.is_some(),
        updated_at,
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn save_university_token(
    State(state): State<AppState>,
    headers: HeaderMap,
    request: Result<Json<SaveUniversityTokenRequest>, JsonRejection>,
) -> Result<Response, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    let cipher = state.jwt_cipher.as_deref().ok_or_else(|| {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "University token storage is not configured on the backend.",
        )
    })?;
    let Json(request) = request.map_err(|_| {
        ApiError::new(
            StatusCode::BAD_REQUEST,
            "Request body must contain valid JSON.",
        )
    })?;
    let token = request.token.trim();
    validate_university_token(token)?;
    let (nonce, ciphertext) = encrypt_university_token(cipher, token)?;
    let updated_at = now()?;

    sqlx::query(
        "INSERT INTO university_tokens (user_id, nonce, ciphertext, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
            nonce = excluded.nonce,
            ciphertext = excluded.ciphertext,
            updated_at = excluded.updated_at",
    )
    .bind(user_id)
    .bind(nonce)
    .bind(ciphertext)
    .bind(updated_at)
    .execute(&state.pool)
    .await
    .map_err(ApiError::internal)?;

    let mut response = Json(UniversityTokenStatus {
        enabled: true,
        saved: true,
        updated_at: Some(updated_at),
    })
    .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn delete_university_token(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<UniversityTokenStatus>, ApiError> {
    let user_id = authenticated_user_id(&state, &headers).await?;
    sqlx::query("DELETE FROM university_tokens WHERE user_id = ?")
        .bind(user_id)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    Ok(Json(UniversityTokenStatus {
        enabled: state.jwt_cipher.is_some(),
        saved: false,
        updated_at: None,
    }))
}

fn parse_encryption_key(value: &str) -> Result<[u8; 32], &'static str> {
    if value.len() != 64 {
        return Err("JWT_ENCRYPTION_KEY must be 64 hexadecimal characters (32 bytes).");
    }
    let mut key = [0_u8; 32];
    for (index, pair) in value.as_bytes().chunks_exact(2).enumerate() {
        let high = (pair[0] as char)
            .to_digit(16)
            .ok_or("JWT_ENCRYPTION_KEY must be hexadecimal.")?;
        let low = (pair[1] as char)
            .to_digit(16)
            .ok_or("JWT_ENCRYPTION_KEY must be hexadecimal.")?;
        key[index] = ((high << 4) | low) as u8;
    }
    Ok(key)
}

fn validate_university_token(token: &str) -> Result<(), ApiError> {
    if token.len() > MAX_UNIVERSITY_TOKEN_BYTES {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "University token must be 16 KB or smaller.",
        ));
    }
    if token.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "University token cannot be empty.",
        ));
    }
    if token
        .chars()
        .any(|character| character.is_whitespace() || character.is_control())
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "University token must not contain whitespace or control characters.",
        ));
    }
    Ok(())
}

fn encrypt_university_token(cipher: &Aes256Gcm, token: &str) -> Result<(String, String), ApiError> {
    let mut nonce_bytes = [0_u8; 12];
    rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, token.as_bytes())
        .map_err(ApiError::internal)?;
    Ok((
        URL_SAFE_NO_PAD.encode(nonce_bytes),
        URL_SAFE_NO_PAD.encode(ciphertext),
    ))
}

fn validate_shortcut_name(name: &str) -> Result<&str, ApiError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Name must be between 1 and 64 characters.",
        ));
    }
    Ok(name)
}

fn normalize_shortcut_url(input: &str) -> Result<String, ApiError> {
    let input = input.trim();
    if input.is_empty() || input.len() > 2048 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid website URL.",
        ));
    }
    let candidate = if input.contains("://") {
        input.to_owned()
    } else {
        format!("https://{input}")
    };
    let mut url = Url::parse(&candidate)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "Enter a valid website URL."))?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
        || url.port().is_some()
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Only public HTTP or HTTPS website URLs are supported.",
        ));
    }
    url.set_fragment(None);
    Ok(url.to_string())
}

async fn fetch_favicon(client: &Client, url: &str) -> Result<Option<String>, String> {
    let website_url = Url::parse(url).map_err(|error| error.to_string())?;
    let host = website_url
        .host_str()
        .ok_or_else(|| "URL has no host".to_owned())?
        .to_owned();
    let port = website_url
        .port_or_known_default()
        .ok_or_else(|| "URL has an unsupported port".to_owned())?;
    let addresses = if let Ok(ip) = host.parse::<IpAddr>() {
        if !is_public_ip(ip) {
            return Err("favicon host does not resolve to a public address".to_owned());
        }
        Vec::new()
    } else {
        let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|error| format!("DNS lookup failed: {error}"))?
            .collect::<HashSet<_>>()
            .into_iter()
            .collect();
        if resolved.is_empty() || resolved.iter().any(|address| !is_public_ip(address.ip())) {
            return Err("favicon host does not resolve exclusively to public addresses".to_owned());
        }
        resolved
    };

    let request_client = if addresses.is_empty() {
        client.clone()
    } else {
        Client::builder()
            .redirect(Policy::none())
            .connect_timeout(std::time::Duration::from_secs(2))
            .timeout(std::time::Duration::from_secs(4))
            .no_proxy()
            .resolve_to_addrs(&host, &addresses)
            .build()
            .map_err(|error| error.to_string())?
    };

    let mut candidates = Vec::new();
    match request_client.get(website_url.clone()).send().await {
        Ok(response) => {
            if response.status().is_success()
                && response
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|value| value.to_str().ok())
                    .is_some_and(|value| value.starts_with("text/html"))
            {
                let mut response = response;
                let mut html = Vec::new();
                while let Some(chunk) = response
                    .chunk()
                    .await
                    .map_err(|error| format!("could not read website response: {error}"))?
                {
                    if html.len() + chunk.len() > MAX_WEBSITE_HTML_BYTES {
                        break;
                    }
                    html.extend_from_slice(&chunk);
                }
                if !html.is_empty() {
                    candidates.extend(discover_favicon_urls(
                        &String::from_utf8_lossy(&html),
                        &website_url,
                    ));
                }
            }
        }
        Err(error) => warn!("Could not inspect website for favicon links: {error}"),
    }

    let mut conventional_favicon = website_url.clone();
    conventional_favicon.set_path("/favicon.ico");
    conventional_favicon.set_query(None);
    conventional_favicon.set_fragment(None);
    if !candidates.contains(&conventional_favicon) {
        candidates.push(conventional_favicon);
    }

    for favicon_url in candidates {
        match fetch_icon_data(&request_client, favicon_url).await {
            Ok(Some(icon_data)) => return Ok(Some(icon_data)),
            Ok(None) => {}
            Err(error) => warn!("Could not retrieve discovered favicon: {error}"),
        }
    }
    Ok(None)
}

fn discover_favicon_urls(html: &str, website_url: &Url) -> Vec<Url> {
    let document = scraper::Html::parse_document(html);
    let selector =
        scraper::Selector::parse("link[href]").expect("static favicon selector is valid");
    let mut candidates = Vec::new();

    for element in document.select(&selector) {
        let rel = element.value().attr("rel").unwrap_or_default();
        if !rel
            .split_ascii_whitespace()
            .any(|value| matches!(value.to_ascii_lowercase().as_str(), "icon" | "shortcut"))
        {
            continue;
        }

        let Some(href) = element.value().attr("href") else {
            continue;
        };
        let Ok(icon_url) = website_url.join(href) else {
            continue;
        };
        if !matches!(icon_url.scheme(), "http" | "https")
            || !icon_url.username().is_empty()
            || icon_url.password().is_some()
            || icon_url.origin() != website_url.origin()
        {
            continue;
        }
        if !candidates.contains(&icon_url) {
            candidates.push(icon_url);
        }
    }

    candidates
}

async fn fetch_icon_data(client: &Client, favicon_url: Url) -> Result<Option<String>, String> {
    let response = client
        .get(favicon_url)
        .send()
        .await
        .map_err(|error| format!("favicon request failed: {error}"))?;
    if !response.status().is_success() {
        return Ok(None);
    }

    let content_type = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if !matches!(
        content_type.as_str(),
        "image/png"
            | "image/jpeg"
            | "image/gif"
            | "image/webp"
            | "image/x-icon"
            | "image/vnd.microsoft.icon"
            | "image/avif"
            | "image/svg+xml"
    ) {
        return Ok(None);
    }

    if response
        .content_length()
        .is_some_and(|length| length > MAX_FAVICON_BYTES as u64)
    {
        return Ok(None);
    }
    let mut response = response;
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("could not read favicon response: {error}"))?
    {
        if bytes.len() + chunk.len() > MAX_FAVICON_BYTES {
            return Ok(None);
        }
        bytes.extend_from_slice(&chunk);
    }
    if bytes.is_empty() {
        return Ok(None);
    }
    use base64::Engine as _;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(Some(format!("data:{content_type};base64,{encoded}")))
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !ip.is_private()
                && !ip.is_loopback()
                && !ip.is_link_local()
                && !ip.is_unspecified()
                && !ip.is_broadcast()
                && !ip.is_multicast()
                && a != 0
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 192 && b == 0 && c == 0)
                && !(a == 192 && b == 0 && c == 2)
                && !(a == 192 && b == 88 && c == 99)
                && !(a == 198 && (b == 18 || b == 19))
                && !(a == 198 && b == 51 && c == 100)
                && !(a == 203 && b == 0 && c == 113)
                && a < 240
        }
        IpAddr::V6(ip) => {
            if let Some(ipv4) = ip.to_ipv4_mapped() {
                return is_public_ip(IpAddr::V4(ipv4));
            }
            let segments = ip.segments();
            (segments[0] & 0xe000) == 0x2000
                && !ip.is_loopback()
                && !ip.is_unspecified()
                && !ip.is_multicast()
                && !ip.is_unique_local()
                && !ip.is_unicast_link_local()
                && !(segments[0] == 0x2001 && matches!(segments[1], 0x0000 | 0x0db8))
                && segments[0] != 0x2002
        }
    }
}

fn validate_username(username: &str) -> Result<(), ApiError> {
    let length = username.chars().count();
    if !(2..=32).contains(&length) || username.chars().any(char::is_control) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Username must be 2–32 characters and contain no control characters.",
        ));
    }
    Ok(())
}

fn validate_password(password: &str) -> Result<(), ApiError> {
    let length = password.chars().count();
    if !(8..=128).contains(&length) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Password must be between 8 and 128 characters.",
        ));
    }
    Ok(())
}

fn normalize_email(email: &str) -> Result<String, ApiError> {
    let email = email.trim().to_ascii_lowercase();
    let Some((local, domain)) = email.split_once('@') else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid email address.",
        ));
    };
    if email.len() > 254
        || local.is_empty()
        || domain.is_empty()
        || !domain.contains('.')
        || email.chars().any(char::is_whitespace)
        || email.matches('@').count() != 1
        || domain.starts_with('.')
        || domain.ends_with('.')
    {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Enter a valid email address.",
        ));
    }
    Ok(email)
}

async fn hash_password(
    password: impl Into<String>,
) -> Result<String, argon2::password_hash::Error> {
    let password = password.into();
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        Argon2::default()
            .hash_password(password.as_bytes(), &salt)
            .map(|hash| hash.to_string())
    })
    .await
    .map_err(|_| argon2::password_hash::Error::Crypto)?
}

fn verify_password(password: &str, hash: &str) -> Result<bool, argon2::password_hash::Error> {
    let parsed_hash = PasswordHash::new(hash)?;
    Ok(Argon2::default()
        .verify_password(password.as_bytes(), &parsed_hash)
        .is_ok())
}

fn random_token() -> String {
    let mut bytes = [0_u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    URL_SAFE_NO_PAD.encode(bytes)
}

fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn session_token(headers: &HeaderMap) -> Option<String> {
    let cookie_header = headers.get(header::COOKIE)?.to_str().ok()?;
    cookie_header
        .split(';')
        .filter_map(|part| part.trim().split_once('='))
        .find_map(|(name, value)| {
            (name == "studyspace_session" && !value.is_empty()).then(|| value.to_owned())
        })
}

async fn create_session(state: &AppState, user_id: &str) -> Result<String, ApiError> {
    let token = random_token();
    let expires_at = now()?
        .checked_add(SESSION_SECONDS)
        .ok_or_else(|| ApiError::internal("session expiry overflow"))?;
    sqlx::query("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .bind(hash_token(&token))
        .bind(user_id)
        .bind(expires_at)
        .execute(&state.pool)
        .await
        .map_err(ApiError::internal)?;
    Ok(token)
}

fn now() -> Result<i64, ApiError> {
    let timestamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(ApiError::internal)?
        .as_secs();
    i64::try_from(timestamp).map_err(ApiError::internal)
}

fn set_session_cookie(response: &mut Response, token: &str, secure: bool) -> Result<(), ApiError> {
    let secure_attribute = if secure { "; Secure" } else { "" };
    let cookie = format!(
        "studyspace_session={token}; HttpOnly; SameSite=Lax; Path=/api; Max-Age={SESSION_SECONDS}{secure_attribute}"
    );
    let value = HeaderValue::from_str(&cookie)
        .map_err(|_| ApiError::internal("invalid session cookie header"))?;
    response.headers_mut().insert(header::SET_COOKIE, value);
    Ok(())
}

fn clear_session_cookie(response: &mut Response, secure: bool) -> Result<(), ApiError> {
    let secure_attribute = if secure { "; Secure" } else { "" };
    let cookie = format!(
        "studyspace_session=; HttpOnly; SameSite=Lax; Path=/api; Max-Age=0{secure_attribute}"
    );
    let value = HeaderValue::from_str(&cookie)
        .map_err(|_| ApiError::internal("invalid session cookie header"))?;
    response.headers_mut().insert(header::SET_COOKIE, value);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        SaveCalendarEventRequest, SaveGradeRequest, SaveTimeEntryRequest, SaveTimeGoalRequest,
        encrypt_university_token, ensure_course_column, is_public_ip, normalize_email,
        normalize_shortcut_url, parse_encryption_key, valid_calendar_date, validate_calendar_event,
        validate_course_fields, validate_grade, validate_note_fields, validate_password,
        validate_shortcut_name, validate_task_text, validate_time_entry, validate_time_goal,
        validate_topic_name, validate_university_token, validate_username,
    };
    use aes_gcm::{
        Aes256Gcm, Nonce,
        aead::{Aead, KeyInit},
    };
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
    use sqlx::sqlite::SqlitePoolOptions;
    use std::net::IpAddr;

    #[test]
    fn email_is_normalized_and_validated() {
        assert_eq!(
            normalize_email("  STUDENT@example.com ").unwrap(),
            "student@example.com"
        );
        assert!(normalize_email("not-an-email").is_err());
    }

    #[test]
    fn username_and_password_limits_are_enforced() {
        assert!(validate_username("Sam").is_ok());
        assert!(validate_username(" ").is_err());
        assert!(validate_password("password1").is_ok());
        assert!(validate_password("short").is_err());
    }

    #[test]
    fn note_titles_and_content_are_bounded() {
        assert_eq!(
            validate_note_fields("  Lecture notes  ", "Topic one").unwrap(),
            ("Lecture notes", "Topic one")
        );
        assert!(validate_note_fields(" ", "content").is_err());
        assert!(validate_note_fields(&"t".repeat(121), "content").is_err());
        assert!(validate_note_fields("Title", &"x".repeat(50_001)).is_err());
    }

    #[test]
    fn task_text_is_trimmed_and_bounded() {
        assert_eq!(
            validate_task_text("  Review lecture  ").unwrap(),
            "Review lecture"
        );
        assert!(validate_task_text(" ").is_err());
        assert!(validate_task_text(&"t".repeat(301)).is_err());
        assert!(validate_task_text("task\nwith newline").is_err());
    }

    #[test]
    fn grades_need_no_details_but_stay_within_range() {
        let check = |name: &str, grade, date: Option<&str>| {
            validate_grade(&SaveGradeRequest {
                course_id: None,
                name: name.to_owned(),
                grade,
                grade_date: date.map(str::to_owned),
            })
            .map(str::to_owned)
            .ok()
        };
        assert_eq!(check(" ", None, None).as_deref(), Some(""));
        assert!(check("Exam", Some(0), Some("2027-01-20")).is_some());
        assert!(check("Exam", Some(2_000), None).is_some());
        assert!(check("Exam", Some(2_001), None).is_none());
        assert!(check("Exam", Some(-1), None).is_none());
        assert!(check(&"x".repeat(121), None, None).is_none());
        assert!(check("Exam", None, Some("2027-02-30")).is_none());
    }

    #[test]
    fn goals_require_a_known_period_and_a_reachable_target() {
        let check = |period: &str, minutes, from_date: &str| {
            validate_time_goal(&SaveTimeGoalRequest {
                from_date: from_date.to_owned(),
                topic_id: None,
                period: period.to_owned(),
                minutes,
                name: String::new(),
            })
        };
        assert!(check("total", 60_000, "2026-12-30").is_ok());
        assert!(check("daily", 1_440, "2026-12-30").is_ok());
        assert!(check("daily", 1_441, "2026-12-30").is_err());
        assert!(check("weekly", 0, "2026-12-30").is_err());
        assert!(check("yearly", 60, "2026-12-30").is_err());
        assert!(check("monthly", 60, "2026-02-30").is_err());
    }

    #[test]
    fn topic_names_are_trimmed_and_bounded() {
        assert_eq!(validate_topic_name("  AM ").unwrap(), "AM");
        assert!(validate_topic_name(" ").is_err());
        assert!(validate_topic_name(&"t".repeat(65)).is_err());
        assert!(validate_topic_name("A\nM").is_err());
    }

    #[test]
    fn time_entries_allow_open_end_and_reject_reversed_times() {
        let check = |started_at, ended_at| {
            validate_time_entry(&SaveTimeEntryRequest {
                started_at,
                ended_at,
                topic_id: None,
            })
        };
        assert!(check(1_000, None).is_ok());
        assert!(check(1_000, Some(1_000)).is_ok());
        assert!(check(1_000, Some(4_600)).is_ok());
        assert!(check(1_000, Some(999)).is_err());
        assert!(check(-1, None).is_err());
        assert!(check(1_000, Some(i64::MAX)).is_err());
    }

    fn calendar_event_request() -> SaveCalendarEventRequest {
        SaveCalendarEventRequest {
            title: "  Study group  ".to_owned(),
            description: "Review chapter 3".to_owned(),
            color: "#bda7f5".to_owned(),
            event_type: "event".to_owned(),
            schedule: "once".to_owned(),
            event_date: Some("2024-02-29".to_owned()),
            start_date: None,
            end_date: None,
            weekdays: Vec::new(),
            start_time: Some("09:30".to_owned()),
            end_time: Some("10:30".to_owned()),
            reminder_days: 2,
            course_id: None,
        }
    }

    #[test]
    fn calendar_events_validate_dates_times_and_reminders() {
        assert!(valid_calendar_date("2024-02-29"));
        assert!(!valid_calendar_date("2023-02-29"));
        assert!(!valid_calendar_date("0000-01-01"));
        assert!(!valid_calendar_date("2024-13-01"));

        let valid_event = validate_calendar_event(calendar_event_request()).unwrap();
        assert_eq!(valid_event.title, "Study group");
        assert_eq!(valid_event.event_date.as_deref(), Some("2024-02-29"));
        assert_eq!(valid_event.reminder_days, 2);

        let mut invalid_event = calendar_event_request();
        invalid_event.start_time = Some("25:00".to_owned());
        assert!(validate_calendar_event(invalid_event).is_err());

        let mut invalid_event = calendar_event_request();
        invalid_event.end_time = Some("09:00".to_owned());
        assert!(validate_calendar_event(invalid_event).is_err());

        let mut invalid_event = calendar_event_request();
        invalid_event.reminder_days = 31;
        assert!(validate_calendar_event(invalid_event).is_err());
    }

    #[test]
    fn weekly_classes_require_valid_ranges_and_weekdays() {
        let mut class = calendar_event_request();
        class.event_type = "class".to_owned();
        class.schedule = "weekly".to_owned();
        class.event_date = None;
        class.start_date = Some("2025-09-01".to_owned());
        class.end_date = Some("2025-12-31".to_owned());
        class.weekdays = vec![2, 1, 2];

        let valid_class = validate_calendar_event(class).unwrap();
        assert_eq!(valid_class.weekdays, vec![1, 2]);

        let mut invalid_class = calendar_event_request();
        invalid_class.event_type = "class".to_owned();
        invalid_class.schedule = "weekly".to_owned();
        invalid_class.event_date = None;
        invalid_class.start_date = Some("2025-12-31".to_owned());
        invalid_class.end_date = Some("2025-09-01".to_owned());
        invalid_class.weekdays = vec![1];
        assert!(validate_calendar_event(invalid_class).is_err());

        let mut invalid_class = calendar_event_request();
        invalid_class.event_type = "class".to_owned();
        invalid_class.schedule = "weekly".to_owned();
        invalid_class.event_date = None;
        invalid_class.start_date = Some("2025-09-01".to_owned());
        invalid_class.end_date = Some("2025-12-31".to_owned());
        invalid_class.weekdays = vec![0];
        assert!(validate_calendar_event(invalid_class).is_err());
    }

    #[test]
    fn shortcut_urls_are_normalized_and_reject_unsafe_schemes() {
        assert_eq!(
            normalize_shortcut_url("example.com").unwrap(),
            "https://example.com/"
        );
        assert_eq!(
            normalize_shortcut_url("https://example.com/study#section").unwrap(),
            "https://example.com/study"
        );
        assert!(normalize_shortcut_url("javascript:alert(1)").is_err());
        assert!(normalize_shortcut_url("https://user:pass@example.com").is_err());
        assert!(normalize_shortcut_url("http://example.com:8080").is_err());
    }

    #[test]
    fn shortcut_names_are_trimmed_and_bounded() {
        assert_eq!(
            validate_shortcut_name("  Course portal  ").unwrap(),
            "Course portal"
        );
        assert!(validate_shortcut_name(" ").is_err());
        assert!(validate_shortcut_name(&"x".repeat(65)).is_err());
        assert!(validate_shortcut_name("bad\nname").is_err());
    }

    #[test]
    fn course_names_and_colors_are_validated() {
        assert_eq!(
            validate_course_fields("  Biology  ", "#bda7f5").unwrap(),
            ("Biology", "#bda7f5")
        );
        assert!(validate_course_fields(" ", "#bda7f5").is_err());
        assert!(validate_course_fields("Biology", "red").is_err());
    }

    #[tokio::test]
    async fn course_columns_are_added_to_existing_resource_tables() {
        let pool = SqlitePoolOptions::new()
            .max_connections(1)
            .connect("sqlite::memory:")
            .await
            .unwrap();
        sqlx::query(
            "CREATE TABLE courses (id TEXT PRIMARY KEY, user_id TEXT, name TEXT, color TEXT, created_at INTEGER)",
        )
        .execute(&pool)
        .await
        .unwrap();
        for (table, sql) in [
            ("shortcuts", "CREATE TABLE shortcuts (id TEXT PRIMARY KEY)"),
            ("notes", "CREATE TABLE notes (id TEXT PRIMARY KEY)"),
            (
                "calendar_events",
                "CREATE TABLE calendar_events (id TEXT PRIMARY KEY)",
            ),
        ] {
            sqlx::query(sql).execute(&pool).await.unwrap();
            ensure_course_column(&pool, table).await.unwrap();
            ensure_course_column(&pool, table).await.unwrap();
            let column_exists: i64 = sqlx::query_scalar(&format!(
                "SELECT COUNT(*) FROM pragma_table_info('{table}') WHERE name = 'course_id'"
            ))
            .fetch_one(&pool)
            .await
            .unwrap();
            assert_eq!(column_exists, 1);
        }
    }

    #[test]
    fn favicon_fetch_ip_policy_rejects_non_public_addresses() {
        let public: IpAddr = "1.1.1.1".parse().unwrap();
        let private: IpAddr = "10.0.0.1".parse().unwrap();
        let loopback: IpAddr = "127.0.0.1".parse().unwrap();
        let metadata: IpAddr = "169.254.169.254".parse().unwrap();
        assert!(is_public_ip(public));
        assert!(!is_public_ip(private));
        assert!(!is_public_ip(loopback));
        assert!(!is_public_ip(metadata));
    }

    #[test]
    fn favicon_discovery_only_accepts_same_origin_links() {
        let website_url = super::Url::parse("https://example.com/study/page").unwrap();
        let html = r#"
            <link rel="icon" href="/assets/site-icon.png">
            <link rel="shortcut icon" href="../favicon.svg">
            <link rel="icon" href="https://icons.example.net/icon.png">
            <link rel="icon" href="javascript:alert(1)">
        "#;
        let urls = super::discover_favicon_urls(html, &website_url);
        assert_eq!(urls.len(), 2);
        assert_eq!(urls[0].as_str(), "https://example.com/assets/site-icon.png");
        assert_eq!(urls[1].as_str(), "https://example.com/favicon.svg");
    }

    #[test]
    fn jwt_encryption_key_requires_32_bytes_of_hex() {
        assert_eq!(parse_encryption_key(&"ab".repeat(32)).unwrap(), [0xab; 32]);
        assert!(parse_encryption_key("too-short").is_err());
        assert!(parse_encryption_key(&"xz".repeat(32)).is_err());
    }

    #[test]
    fn opaque_university_tokens_are_accepted() {
        assert!(validate_university_token("A1B2C3D4E5F6-m1.alunosW2").is_ok());
        assert!(validate_university_token("").is_err());
        assert!(validate_university_token("token with spaces").is_err());
        assert!(validate_university_token("token\nwith newline").is_err());
    }

    #[test]
    fn university_tokens_are_encrypted_before_storage() {
        let token = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2ln";
        assert!(validate_university_token(token).is_ok());
        assert!(validate_university_token("not-a-jwt").is_ok());

        let cipher = Aes256Gcm::new_from_slice(&[42; 32]).unwrap();
        let (encoded_nonce, encoded_ciphertext) = encrypt_university_token(&cipher, token).unwrap();
        assert!(!encoded_ciphertext.contains(token));
        let nonce_bytes = URL_SAFE_NO_PAD.decode(encoded_nonce).unwrap();
        let nonce = Nonce::from_slice(&nonce_bytes);
        let ciphertext = URL_SAFE_NO_PAD.decode(encoded_ciphertext).unwrap();
        let plaintext = cipher.decrypt(nonce, ciphertext.as_ref()).unwrap();
        assert_eq!(String::from_utf8(plaintext).unwrap(), token);
    }
}
