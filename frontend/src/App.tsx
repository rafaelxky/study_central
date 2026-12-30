import { useEffect, useRef, useState, type FormEvent } from 'react'
import './App.css'
import { formatRgb, hexToHsv, hsvToHex, parseColor, randomColor } from './colors.ts'
import { localDateString, parseLocalDate, shiftDate } from './dates.ts'
import {
  continuesWhenReopened,
  currentVersion,
  editFromDate,
  formatDurationInput,
  goalHistory,
  goalProgress,
  parseDuration,
  type Goal,
  type GoalPeriod,
  type GoalResult,
} from './goals.ts'
import { formatGrade, parseGrade, PASSING_GRADE } from './grades.ts'

type IconName =
  | 'grade'
  | 'search'
  | 'chevron'
  | 'bell'
  | 'plus'
  | 'external'
  | 'trash'
  | 'globe'
  | 'key'
  | 'home'
  | 'notes'
  | 'pin'
  | 'check'
  | 'calendar'
  | 'clock'
  | 'edit'
  | 'required'
type AuthMode = 'login' | 'register'
type WorkspacePage = 'dashboard' | 'courses' | 'notes' | 'calendar' | 'hours' | 'goals' | 'grades' | 'notifications'

type User = {
  id: string
  username: string
  email: string
}

type AuthResponse = {
  user?: User | null
  error?: string
}

type Course = {
  id: string
  name: string
  color: string
  created_at: number
}

type CoursesResponse = {
  courses?: Course[]
  course?: Course
  error?: string
}

// grade is hundredths of a point out of 20, null until known.
type Grade = {
  id: string
  course_id: string | null
  name: string
  grade: number | null
  grade_date: string | null
}

type GradesResponse = {
  grades?: Grade[]
  grade?: Grade
  error?: string
}

type GradeEditorState = {
  grade: Grade | null
  courseId: string
}

type Shortcut = {
  id: string
  name: string
  url: string
  icon_data: string | null
  course_id: string | null
}

type ShortcutsResponse = {
  shortcuts?: Shortcut[]
  shortcut?: Shortcut
  error?: string
}

type Note = {
  id: string
  title: string
  content: string
  pinned: boolean
  updated_at: number
  course_id: string | null
}

type NotesResponse = {
  notes?: Note[]
  note?: Note
  error?: string
}

type Task = {
  id: string
  text: string
  completed: boolean
  created_at: number
}

type TasksResponse = {
  tasks?: Task[]
  task?: Task
  error?: string
}

type CalendarEvent = {
  id: string
  title: string
  description: string
  color: string
  event_type: 'event' | 'class'
  schedule: 'once' | 'weekly'
  event_date: string | null
  start_date: string | null
  end_date: string | null
  weekdays: number[]
  start_time: string | null
  end_time: string | null
  reminder_days: number
  course_id: string | null
}

type CalendarEventsResponse = {
  events?: CalendarEvent[]
  event?: CalendarEvent
  error?: string
}

type CalendarEventDraft = Omit<CalendarEvent, 'id'>

type CalendarReminder = {
  event: CalendarEvent
  occurrenceDate: string
  reminderDate: string
}

type TimeEntry = {
  id: string
  started_at: number
  ended_at: number | null
  topic_id: string | null
}

// Every course has its own topic; course_id is null for the other topics.
type TimeTopic = {
  id: string
  name: string
  course_id: string | null
}

type TimeTopicsResponse = {
  topics?: TimeTopic[]
  topic?: TimeTopic
  error?: string
}

type TimeEntriesResponse = {
  entries?: TimeEntry[]
  entry?: TimeEntry
  error?: string
}

type TimeGoalsResponse = {
  goals?: Goal[]
  goal?: Goal
  error?: string
}

type GoalDraft = {
  goal: Goal | null
  topicId: string
  period: GoalPeriod
  duration: string
  name: string
}

type TimeEntryDraft = {
  id: string | null
  day: string
  start: string
  end: string
  topicId: string
  // Whole days an existing entry runs beyond its end time, so editing does not shorten it.
  extraDays: number
}

type UniversityTokenStatus = {
  enabled: boolean
  saved: boolean
  updated_at: number | null
  error?: string
}

const CACHED_USER_KEY = 'studyspace.cached-user'
const GOAL_PERIODS: { value: GoalPeriod; label: string }[] = [
  { value: 'total', label: 'Total' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]
const WEEKDAYS = [
  { value: 1, short: 'Mon', label: 'Monday' },
  { value: 2, short: 'Tue', label: 'Tuesday' },
  { value: 3, short: 'Wed', label: 'Wednesday' },
  { value: 4, short: 'Thu', label: 'Thursday' },
  { value: 5, short: 'Fri', label: 'Friday' },
  { value: 6, short: 'Sat', label: 'Saturday' },
  { value: 7, short: 'Sun', label: 'Sunday' },
]

function formatCalendarDate(date: string, options?: Intl.DateTimeFormatOptions): string {
  return parseLocalDate(date).toLocaleDateString(undefined, options ?? {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}

function formatReminderDate(date: string, today: string): string {
  const [year, month, day] = date.split('-').map(Number)
  const [todayYear, todayMonth, todayDay] = today.split('-').map(Number)
  const dayDifference = (
    Date.UTC(year, month - 1, day) - Date.UTC(todayYear, todayMonth - 1, todayDay)
  ) / 86_400_000
  if (dayDifference === 0) return 'Today'
  if (dayDifference === 1) return 'Tomorrow'
  return `In ${dayDifference} days`
}

function eventOccursOnDate(event: CalendarEvent, date: string): boolean {
  if (event.schedule === 'once') return event.event_date === date
  if (!event.start_date || !event.end_date || date < event.start_date || date > event.end_date) return false
  const weekday = parseLocalDate(date).getDay() || 7
  return event.weekdays.includes(weekday)
}

function getCalendarReminders(events: CalendarEvent[], today = localDateString(new Date())): CalendarReminder[] {
  const reminders: CalendarReminder[] = []
  for (const event of events) {
    if (event.reminder_days === 0) continue
    for (let offset = 0; offset <= 60; offset += 1) {
      const occurrenceDate = shiftDate(today, offset)
      if (!eventOccursOnDate(event, occurrenceDate)) continue
      const reminderDate = shiftDate(occurrenceDate, -event.reminder_days)
      if (reminderDate >= today && reminderDate <= shiftDate(today, 30)) {
        reminders.push({ event, occurrenceDate, reminderDate })
      }
    }
  }
  return reminders.sort((a, b) =>
    a.reminderDate.localeCompare(b.reminderDate)
      || a.occurrenceDate.localeCompare(b.occurrenceDate)
      || a.event.title.localeCompare(b.event.title),
  )
}

function workspacePageFromPath(pathname: string): WorkspacePage {
  if (pathname === '/courses' || pathname.startsWith('/courses/')) return 'courses'
  if (pathname === '/notes') return 'notes'
  if (pathname === '/calendar') return 'calendar'
  if (pathname === '/hours') return 'hours'
  if (pathname === '/hours/goals') return 'goals'
  if (pathname === '/grades') return 'grades'
  if (pathname === '/notifications') return 'notifications'
  return 'dashboard'
}

function courseIdFromPath(pathname: string): string | null {
  const prefix = '/courses/'
  if (!pathname.startsWith(prefix)) return null
  try {
    return decodeURIComponent(pathname.slice(prefix.length)) || null
  } catch {
    return null
  }
}

function makeCalendarDraft(date: string): CalendarEventDraft {
  return {
    title: '',
    description: '',
    color: randomColor(),
    event_type: 'event',
    schedule: 'once',
    event_date: date,
    start_date: date,
    end_date: shiftDate(date, 90),
    weekdays: [],
    start_time: null,
    end_time: null,
    reminder_days: 0,
    course_id: null,
  }
}

function getCalendarMonthDates(month: Date): string[] {
  const firstDay = new Date(month.getFullYear(), month.getMonth(), 1)
  const offset = (firstDay.getDay() + 6) % 7
  const firstCell = new Date(firstDay.getFullYear(), firstDay.getMonth(), 1 - offset)
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(firstCell)
    date.setDate(firstCell.getDate() + index)
    return localDateString(date)
  })
}

async function readApiResponse<T extends { error?: string }>(
  response: Response,
  fallbackMessage: string,
): Promise<T> {
  const responseBody = await response.text()
  let result: T

  try {
    result = JSON.parse(responseBody) as T
  } catch {
    const endpoint = response.url
      ? new URL(response.url).pathname
      : 'the API endpoint'
    const contentType = response.headers.get('content-type') ?? 'not provided'
    let responseText = responseBody
    if (contentType.toLowerCase().includes('text/html')) {
      const parsedResponse = new DOMParser().parseFromString(responseBody, 'text/html')
      parsedResponse.querySelectorAll('script, style, noscript').forEach((element) => element.remove())
      responseText = parsedResponse.body.textContent ?? ''
    }
    const excerpt = responseText.replace(/\s+/g, ' ').trim().slice(0, 800)
    const status = `${response.status}${response.statusText ? ` ${response.statusText}` : ''}`
    const server = response.headers.get('server')
    const requestId = response.headers.get('cf-ray')
      ?? response.headers.get('x-request-id')
      ?? response.headers.get('x-correlation-id')
    const retryAfter = response.headers.get('retry-after')
    const message = [
      `The request to ${endpoint} received HTTP ${status}, but the server did not return the expected JSON response.`,
      `Response content type: ${contentType}.`,
      server ? `Server: ${server}.` : '',
      requestId ? `Request ID: ${requestId}.` : '',
      retryAfter ? `Retry after: ${retryAfter}.` : '',
      excerpt ? `Server response: ${excerpt}${responseText.trim().length > 800 ? '…' : ''}` : 'The server returned an empty response body.',
      response.status >= 500
        ? 'This indicates a server, reverse-proxy, or deployment error. Check the backend and proxy logs (or the Worker/D1 logs if deployed); restarting the backend may not resolve a proxy or deployment failure.'
        : 'Check that this API endpoint is served by the application backend.',
    ].filter(Boolean).join(' ')
    throw new Error(message)
  }

  if (!response.ok) {
    throw new Error(result.error ?? fallbackMessage)
  }
  return result
}

function isUser(value: unknown): value is User {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    'username' in value &&
    typeof value.username === 'string' &&
    'email' in value &&
    typeof value.email === 'string'
  )
}

function readCachedUser(): User | null {
  try {
    const storedUser = localStorage.getItem(CACHED_USER_KEY)
    if (!storedUser) return null

    const parsedUser: unknown = JSON.parse(storedUser)
    if (isUser(parsedUser)) return parsedUser

    localStorage.removeItem(CACHED_USER_KEY)
    return null
  } catch {
    // The cache only speeds up the first render; the session check loads the profile anyway.
    return null
  }
}

function cacheUser(user: User | null) {
  try {
    if (user) {
      localStorage.setItem(CACHED_USER_KEY, JSON.stringify(user))
    } else {
      localStorage.removeItem(CACHED_USER_KEY)
    }
  } catch {
    // The cache is optional; the profile is loaded from the server on every visit.
  }
}

function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  const paths: Record<IconName, React.ReactNode> = {
    grade: <><path d="m2 9 10-5 10 5-10 5z" /><path d="M6 11.5V17c3 2.5 9 2.5 12 0v-5.5M22 9v6" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    chevron: <path d="m9 18 6-6-6-6" />,
    bell: <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>,
    plus: <path d="M12 5v14M5 12h14" />,
    external: <><path d="M7 17 17 7M7 7h10v10" /></>,
    trash: <><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v6m6-6v6" /></>,
    globe: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></>,
    key: <><circle cx="8" cy="15" r="5" /><path d="m11.5 11.5 9-9M17 6l3 3m-6 0 3 3" /></>,
    home: <><path d="m3 10 9-7 9 7" /><path d="M5 9v12h14V9M9 21v-7h6v7" /></>,
    notes: <><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6M8 13h8m-8 4h8" /></>,
    pin: <><path d="m16 3 5 5-4 1-4 4 1 4-2 2-3-5-5-3 2-2 4 1 4-4z" /><path d="m9 15-6 6" /></>,
    check: <><circle cx="12" cy="12" r="9" /><path d="m8 12 2.5 2.5L16 9" /></>,
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 11h18" /></>,
    clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
    edit: <><path d="m15 5 4 4M4 20l4-.8L19 8a2.1 2.1 0 0 0-3-3L5 16z" /></>,
    required: <path d="M12 4v16M5 8l14 8M19 8 5 16" />,
  }

  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {paths[name]}
    </svg>
  )
}

type Deletion = {
  title: string
  detail?: string
  onDelete: () => void
}

function DeleteDialog({ deletion, onClose }: { deletion: Deletion; onClose: () => void }) {
  return (
    <div
      className="auth-overlay"
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose()
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section aria-labelledby="delete-dialog-title" aria-modal="true" className="auth-dialog" role="alertdialog">
        <h1 className="delete-dialog-title" id="delete-dialog-title">{deletion.title}</h1>
        {deletion.detail && <p className="delete-dialog-detail">{deletion.detail}</p>}
        <div className="delete-dialog-actions">
          <button autoFocus className="delete-dialog-cancel" onClick={onClose} type="button">Cancel</button>
          <button
            className="delete-dialog-confirm"
            onClick={() => {
              onClose()
              deletion.onDelete()
            }}
            type="button"
          >
            Delete
          </button>
        </div>
      </section>
    </div>
  )
}

// Closes a floating panel when the user clicks anywhere else.
function useCloseOutside(open: boolean, close: () => void) {
  const containerRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef(close)
  useEffect(() => {
    closeRef.current = close
  })
  useEffect(() => {
    if (!open) return
    function handleMouseDown(event: MouseEvent) {
      if (event.target instanceof Node && !containerRef.current?.contains(event.target)) closeRef.current()
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [open])
  return containerRef
}

function ColorPicker({ onChange, value }: { onChange: (color: string) => void; value: string }) {
  const [open, setOpen] = useState(false)
  const [wheel, setWheel] = useState(() => hexToHsv(value))
  const [typed, setTyped] = useState<string | null>(null)
  const containerRef = useCloseOutside(open, () => setOpen(false))
  const buttonRef = useRef<HTMLButtonElement>(null)
  // The wheel remembers hue and saturation that black, white, and gray would lose.
  const hsv = hsvToHex(wheel) === value ? wheel : hexToHsv(value)

  function pick(change: Partial<typeof hsv>) {
    const next = { ...hsv, ...change }
    setWheel(next)
    setTyped(null)
    onChange(hsvToHex(next))
  }

  function pickFromWheel(event: React.PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    const x = event.clientX - box.left - box.width / 2
    const y = event.clientY - box.top - box.height / 2
    pick({
      hue: (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360,
      saturation: Math.min(1, Math.hypot(x, y) / (box.width / 2)),
    })
  }

  function moveOnWheel(event: React.KeyboardEvent) {
    const turn = event.key === 'ArrowRight' ? 5 : event.key === 'ArrowLeft' ? -5 : 0
    const reach = event.key === 'ArrowUp' ? 0.05 : event.key === 'ArrowDown' ? -0.05 : 0
    if (!turn && !reach) return
    event.preventDefault()
    pick({
      hue: (hsv.hue + turn + 360) % 360,
      saturation: Math.min(1, Math.max(0, hsv.saturation + reach)),
    })
  }

  const angle = hsv.hue * Math.PI / 180
  return (
    <div
      className="color-picker"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        setOpen(false)
        buttonRef.current?.focus()
      }}
      ref={containerRef}
    >
      <span id="color-picker-label">Color</span>
      <button
        aria-expanded={open}
        aria-labelledby="color-picker-label color-picker-value"
        className="color-picker-button dropdown-button"
        onClick={() => setOpen((current) => !current)}
        ref={buttonRef}
        type="button"
      >
        <span style={{ backgroundColor: value }} />
        <span id="color-picker-value">{formatRgb(value)}</span>
        <Icon name="chevron" size={15} />
      </button>
      {open && (
        <div className="color-picker-panel">
          <div
            aria-label="Color wheel"
            aria-valuemax={360}
            aria-valuemin={0}
            aria-valuenow={Math.round(hsv.hue)}
            aria-valuetext={formatRgb(value)}
            className="color-wheel"
            onKeyDown={moveOnWheel}
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              pickFromWheel(event)
            }}
            onPointerMove={(event) => {
              if (event.currentTarget.hasPointerCapture(event.pointerId)) pickFromWheel(event)
            }}
            role="slider"
            tabIndex={0}
          >
            <span className="color-wheel-shade" style={{ opacity: 1 - hsv.value }} />
            <span
              className="color-wheel-handle"
              style={{
                backgroundColor: value,
                left: `${50 + Math.sin(angle) * hsv.saturation * 50}%`,
                top: `${50 - Math.cos(angle) * hsv.saturation * 50}%`,
              }}
            />
          </div>
          <label>
            Brightness
            <input
              className="color-brightness"
              max={100}
              min={0}
              onChange={(event) => pick({ value: Number(event.target.value) / 100 })}
              style={{ background: `linear-gradient(to right, #000, ${hsvToHex({ ...hsv, value: 1 })})` }}
              type="range"
              value={Math.round(hsv.value * 100)}
            />
          </label>
          <label>
            RGB
            <input
              autoComplete="off"
              onBlur={() => setTyped(null)}
              onChange={(event) => {
                setTyped(event.target.value)
                const color = parseColor(event.target.value)
                if (color) onChange(color)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter') return
                event.preventDefault()
                setOpen(false)
                buttonRef.current?.focus()
              }}
              value={typed ?? formatRgb(value)}
            />
          </label>
        </div>
      )}
    </div>
  )
}

function CourseSelect({
  courses,
  value,
  onChange,
}: {
  courses: Course[]
  value: string
  onChange: (courseId: string) => void
}) {
  return (
    <label className="course-select">
      Course
      <select onChange={(event) => onChange(event.target.value)} value={value}>
        <option value="">No course</option>
        {courses.map((course) => (
          <option key={course.id} value={course.id}>{course.name}</option>
        ))}
      </select>
    </label>
  )
}

async function authRequest(path: string, body?: object): Promise<AuthResponse> {
  const response = await fetch(`/api/auth/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: body ? JSON.stringify(body) : undefined,
  })

  if (response.status === 204) return {}

  return readApiResponse<AuthResponse>(response, 'Authentication failed.')
}

async function coursesRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<CoursesResponse> {
  const response = await fetch(`/api/courses${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })
  if (response.status === 204) return {}
  return readApiResponse<CoursesResponse>(response, 'Could not manage courses.')
}

async function shortcutsRequest(
  path = '',
  options: { method?: 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<ShortcutsResponse> {
  const response = await fetch(`/api/shortcuts${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<ShortcutsResponse>(response, 'Could not load shortcuts.')
}

async function notesRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<NotesResponse> {
  const response = await fetch(`/api/notes${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<NotesResponse>(response, 'Could not manage notes.')
}

async function tasksRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: object } = {},
): Promise<TasksResponse> {
  const response = await fetch(`/api/tasks${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<TasksResponse>(response, 'Could not manage tasks.')
}

async function calendarEventsRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<CalendarEventsResponse> {
  const response = await fetch(`/api/calendar/events${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<CalendarEventsResponse>(response, 'Could not manage calendar events.')
}

async function gradesRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<GradesResponse> {
  const response = await fetch(`/api/grades${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<GradesResponse>(response, 'Could not manage grades.')
}

async function timeEntriesRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<TimeEntriesResponse> {
  const response = await fetch(`/api/time-entries${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<TimeEntriesResponse>(response, 'Could not manage time entries.')
}

async function timeTopicsRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<TimeTopicsResponse> {
  const response = await fetch(`/api/time-topics${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<TimeTopicsResponse>(response, 'Could not manage topics.')
}

async function timeGoalsRequest(
  path = '',
  options: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: object } = {},
): Promise<TimeGoalsResponse> {
  const response = await fetch(`/api/time-goals${path}`, {
    method: options.method ?? 'GET',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: options.body ? JSON.stringify(options.body) : undefined,
  })

  if (response.status === 204) return {}
  return readApiResponse<TimeGoalsResponse>(response, 'Could not manage goals.')
}

async function universityTokenRequest(
  options: { method?: 'GET' | 'PUT' | 'DELETE'; token?: string } = {},
): Promise<UniversityTokenStatus> {
  const method = options.method ?? 'GET'
  const hasBody = method === 'PUT'
  const response = await fetch('/api/integrations/university/token', {
    method,
    headers: hasBody ? { 'Content-Type': 'application/json' } : undefined,
    credentials: 'same-origin',
    body: hasBody ? JSON.stringify({ token: options.token ?? '' }) : undefined,
  })

  return readApiResponse<UniversityTokenStatus>(response, 'Could not manage the university token.')
}

function localTimeString(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

function localTimestamp(day: string, time: string): number {
  return Math.floor(new Date(`${day}T${time}`).getTime() / 1000)
}

function makeTimeEntryDraft(entry?: TimeEntry): TimeEntryDraft {
  const startDate = entry ? new Date(entry.started_at * 1000) : new Date()
  const draft: TimeEntryDraft = {
    id: entry?.id ?? null,
    day: localDateString(startDate),
    start: localTimeString(startDate),
    end: '',
    topicId: entry?.topic_id ?? '',
    extraDays: 0,
  }
  if (!entry || entry.ended_at === null) return draft
  const endDate = new Date(entry.ended_at * 1000)
  draft.end = localTimeString(endDate)
  const endDay = localDateString(endDate)
  while (draftEndDay(draft) < endDay) draft.extraDays += 1
  return draft
}

// An end time earlier than the start time falls on the next day.
function draftEndDay(draft: TimeEntryDraft): string {
  return shiftDate(draft.day, draft.extraDays + (draft.end < draft.start ? 1 : 0))
}

function currentMinuteTimestamp(): number {
  return Math.floor(Date.now() / 60_000) * 60
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

function formatEntryDate(timestamp: number): string {
  return new Date(timestamp * 1000).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
}

function formatEntryTimes(entry: TimeEntry): string {
  const time = (timestamp: number) =>
    new Date(timestamp * 1000).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  if (entry.ended_at === null) return `Started at ${time(entry.started_at)}`
  const endDate = formatEntryDate(entry.ended_at)
  const endPrefix = endDate === formatEntryDate(entry.started_at) ? '' : `${endDate}, `
  return `${time(entry.started_at)} – ${endPrefix}${time(entry.ended_at)}`
}

function makeGoalDraft(goal?: Goal): GoalDraft {
  if (!goal) return { goal: null, topicId: '', period: 'total', duration: '', name: '' }
  const version = currentVersion(goal)
  return {
    goal,
    topicId: version.topic_id ?? '',
    period: version.period,
    duration: formatDurationInput(version.minutes),
    name: version.name,
  }
}

function formatGoalPeriod(result: GoalResult): string {
  if (result.period === 'monthly') return formatCalendarDate(result.start, { month: 'long', year: 'numeric' })
  const day: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }
  if (result.period === 'daily') return formatCalendarDate(result.start, day)
  return `${formatCalendarDate(result.start, { day: 'numeric', month: 'short' })} – ${formatCalendarDate(result.end, day)}`
}

function GoalsView({
  draft,
  entries,
  goals,
  onDraftChange,
  onGoalsChange,
  topics,
}: {
  draft: GoalDraft | null
  entries: TimeEntry[]
  goals: Goal[]
  onDraftChange: (draft: GoalDraft | null) => void
  onGoalsChange: (update: (goals: Goal[]) => Goal[]) => void
  topics: TimeTopic[]
}) {
  const [today, setToday] = useState(() => localDateString(new Date()))
  // Topic: '' shows every goal, 'all' the goals that cover all topics, otherwise a topic id.
  const [topicFilter, setTopicFilter] = useState('')
  const [nameFilter, setNameFilter] = useState('')
  const [periodFilter, setPeriodFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [historyGoalId, setHistoryGoalId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [draftError, setDraftError] = useState('')
  const [error, setError] = useState('')
  const [deletion, setDeletion] = useState<Deletion | null>(null)

  // Goals restart on their own while the page stays open.
  useEffect(() => {
    const timer = window.setInterval(() => setToday(localDateString(new Date())), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const topicNames = new Map(topics.map((topic) => [topic.id, topic.name]))
  const topicName = (topicId: string | null) => topicId === null ? 'All topics' : topicNames.get(topicId) ?? ''
  const periodLabel = (period: GoalPeriod) => GOAL_PERIODS.find((item) => item.value === period)?.label ?? ''

  // Unnamed goals go by their topic.
  function goalTitle(goal: Goal): string {
    const version = currentVersion(goal)
    return version.name || topicName(version.topic_id)
  }

  function goalStatus(goal: Goal): 'active' | 'completed' | 'closed' {
    if (currentVersion(goal).closed_on !== null) return 'closed'
    return goalProgress(goal, entries, today).completed ? 'completed' : 'active'
  }

  function matchesFilters(goal: Goal): boolean {
    const version = currentVersion(goal)
    return goalTitle(goal).toLowerCase().includes(nameFilter.trim().toLowerCase())
      && (!topicFilter || (version.topic_id ?? 'all') === topicFilter)
      && (!periodFilter || version.period === periodFilter)
      && (!statusFilter || goalStatus(goal) === statusFilter)
  }

  function clearFilters() {
    setNameFilter('')
    setTopicFilter('')
    setPeriodFilter('')
    setStatusFilter('')
  }

  function closeEditor() {
    setDraftError('')
    onDraftChange(null)
  }

  async function submitGoal(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft) return
    const minutes = parseDuration(draft.duration)
    if (minutes === null) {
      setDraftError('Enter hours and minutes, such as 6:30.')
      return
    }
    setSaving(true)
    setDraftError('')
    try {
      const { goal } = await timeGoalsRequest(draft.goal ? `/${encodeURIComponent(draft.goal.id)}` : '', {
        method: draft.goal ? 'PUT' : 'POST',
        body: {
          topic_id: draft.topicId || null,
          period: draft.period,
          minutes,
          name: draft.name,
          from_date: draft.goal ? editFromDate(draft.goal, draft.period, today) : today,
        },
      })
      if (!goal) throw new Error('The server did not return the goal.')
      onGoalsChange((current) => [...current.filter((item) => item.id !== goal.id), goal])
      if (!matchesFilters(goal)) clearFilters()
      closeEditor()
    } catch (requestError) {
      setDraftError(requestError instanceof Error ? requestError.message : 'Could not save the goal.')
    } finally {
      setSaving(false)
    }
  }

  async function setGoalClosed(goal: Goal, closed: boolean) {
    setError('')
    try {
      const { topic_id, period, minutes, name } = currentVersion(goal)
      const path = `/${encodeURIComponent(goal.id)}`
      const { goal: saved } = closed || continuesWhenReopened(goal, today)
        ? await timeGoalsRequest(`${path}/closed`, { method: 'PUT', body: { closed_on: closed ? today : null } })
        : await timeGoalsRequest(path, { method: 'PUT', body: { topic_id, period, minutes, name, from_date: today } })
      if (!saved) throw new Error('The server did not return the goal.')
      onGoalsChange((current) => current.map((item) => item.id === saved.id ? saved : item))
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not update the goal.')
    }
  }

  async function removeGoal(goal: Goal) {
    setError('')
    try {
      await timeGoalsRequest(`/${encodeURIComponent(goal.id)}`, { method: 'DELETE' })
      onGoalsChange((current) => current.filter((item) => item.id !== goal.id))
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not delete the goal.')
    }
  }

  const periodOrder = (goal: Goal) => GOAL_PERIODS.findIndex((item) => item.value === currentVersion(goal).period)
  const activeFilters = [nameFilter.trim(), topicFilter, periodFilter, statusFilter].filter(Boolean).length
  const isClosed = (goal: Goal) => currentVersion(goal).closed_on !== null
  const visibleGoals = goals.filter(matchesFilters).sort((a, b) =>
    Number(isClosed(a)) - Number(isClosed(b))
      || goalTitle(a).localeCompare(goalTitle(b))
      || periodOrder(a) - periodOrder(b)
      || a.id.localeCompare(b.id),
  )

  return (
    <>
      {error && <p className="global-error" role="alert">{error}</p>}
      <div className="goals-filters">
        <FilterMenu active={activeFilters}>
          <label>
            Name
            <input onChange={(event) => setNameFilter(event.target.value)} type="search" value={nameFilter} />
          </label>
          <label>
            Topic
            <select onChange={(event) => setTopicFilter(event.target.value)} value={topicFilter}>
              <option value="">Any</option>
              <option value="all">All topics</option>
              {topics.map((topic) => (
                <option key={topic.id} value={topic.id}>{topic.name}</option>
              ))}
            </select>
          </label>
          <label>
            Period
            <select onChange={(event) => setPeriodFilter(event.target.value)} value={periodFilter}>
              <option value="">Any</option>
              {GOAL_PERIODS.map((period) => (
                <option key={period.value} value={period.value}>{period.label}</option>
              ))}
            </select>
          </label>
          <label>
            Status
            <select onChange={(event) => setStatusFilter(event.target.value)} value={statusFilter}>
              <option value="">Any</option>
              <option value="active">In progress</option>
              <option value="completed">Completed</option>
              <option value="closed">Closed</option>
            </select>
          </label>
          {activeFilters > 0 && (
            <button className="text-action" onClick={clearFilters} type="button">Clear</button>
          )}
        </FilterMenu>
      </div>
      {goals.length === 0 ? (
        <div className="empty-shortcuts">
          <span className="empty-shortcuts-icon"><Icon name="check" size={22} /></span>
          <h2>No goals yet</h2>
        </div>
      ) : visibleGoals.length === 0 ? (
        <div className="shortcuts-message">No goals found.</div>
      ) : (
        <ul aria-label="Your goals" className="hours-list">
          {visibleGoals.map((goal) => {
            const version = currentVersion(goal)
            const progress = goalProgress(goal, entries, today)
            const history = goalHistory(goal, entries, today)
            const title = goalTitle(goal)
            const name = `${title}, ${periodLabel(version.period)}`
            const percent = Math.min(100, Math.floor((progress.seconds / progress.targetSeconds) * 100))
            const secondsLeft = progress.targetSeconds - progress.seconds
            const historyOpen = historyGoalId === goal.id
            return (
              <li className={version.closed_on === null ? 'goal' : 'goal goal-closed'} key={goal.id}>
                <div className="goal-heading">
                  <div className="hours-entry-title">
                    <strong>{title}</strong>
                    {version.name && <span className="hours-entry-topic">{topicName(version.topic_id)}</span>}
                    <span className="hours-entry-topic">{periodLabel(version.period)}</span>
                  </div>
                  <button
                    aria-label={`${version.closed_on === null ? 'Close' : 'Reopen'} ${name}`}
                    className="hours-end-button goal-close-button"
                    onClick={() => void setGoalClosed(goal, version.closed_on === null)}
                    type="button"
                  >
                    {version.closed_on === null ? 'Close' : 'Reopen'}
                  </button>
                  {version.closed_on === null && (
                    <button
                      aria-label={`Edit ${name}`}
                      className="calendar-item-button"
                      onClick={() => onDraftChange(makeGoalDraft(goal))}
                      title="Edit"
                      type="button"
                    >
                      <Icon name="edit" size={15} />
                    </button>
                  )}
                  <button
                    aria-label={`Delete ${name}`}
                    className="calendar-item-button calendar-item-delete"
                    onClick={() => setDeletion({
                      title: `Delete ${title} (${periodLabel(version.period)})?`,
                      detail: history.length > 0 ? 'Its history will be deleted. Your hours will be kept.' : 'Your hours will be kept.',
                      onDelete: () => void removeGoal(goal),
                    })}
                    title="Delete"
                    type="button"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
                <div
                  aria-label={name}
                  aria-valuemax={100}
                  aria-valuemin={0}
                  aria-valuenow={percent}
                  className="goal-bar"
                  role="progressbar"
                >
                  <span className={progress.completed ? 'goal-bar-completed' : undefined} style={{ width: `${percent}%` }} />
                </div>
                <div className="goal-status">
                  <span>{formatDuration(progress.seconds)} / {formatDuration(progress.targetSeconds)}</span>
                  {version.closed_on !== null && (
                    <span>Closed {formatCalendarDate(version.closed_on, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                  )}
                  {progress.completed ? (
                    <span className="goal-completed">
                      Completed{progress.completedOn && ` ${formatCalendarDate(progress.completedOn, { day: 'numeric', month: 'short', year: 'numeric' })}`}
                    </span>
                  ) : version.closed_on === null && (
                    <span>
                      {formatDuration(Math.ceil(secondsLeft / 60) * 60)} left
                      {progress.daysLeft !== null && progress.daysLeft > 1
                        && ` · ${formatDuration(Math.ceil(secondsLeft / progress.daysLeft / 60) * 60)}/day`}
                    </span>
                  )}
                  {history.length > 0 && (
                    <button
                      aria-expanded={historyOpen}
                      aria-label={`History of ${name}`}
                      className="text-action goal-history-button"
                      onClick={() => setHistoryGoalId(historyOpen ? null : goal.id)}
                      type="button"
                    >
                      History {history.filter((result) => result.completed).length}/{history.length}
                    </button>
                  )}
                </div>
                {historyOpen && history.length > 0 && (
                  <ul aria-label={`Past results of ${name}`} className="goal-history">
                    {history.map((result) => (
                      <li key={`${result.period}-${result.start}`}>
                        <span>{formatGoalPeriod(result)}</span>
                        <span>{formatDuration(result.seconds)} / {formatDuration(result.targetSeconds)}</span>
                        <span className={result.completed ? 'goal-completed' : 'goal-missed'}>
                          {result.completed ? 'Completed' : 'Missed'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {draft && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) closeEditor()
          }}
        >
          <section aria-labelledby="goal-editor-title" aria-modal="true" className="auth-dialog" role="dialog">
            <button aria-label="Close" className="auth-close" onClick={closeEditor} type="button">×</button>
            <span className="university-icon"><Icon name="check" size={19} /></span>
            <h1 id="goal-editor-title">{draft.goal ? 'Edit goal' : 'Add goal'}</h1>
            <form className="auth-form" onSubmit={submitGoal}>
              <label className="course-select">
                Topic
                <select onChange={(event) => onDraftChange({ ...draft, topicId: event.target.value })} value={draft.topicId}>
                  <option value="">All topics</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>{topic.name}</option>
                  ))}
                </select>
              </label>
              <label className="course-select">
                Period
                <select
                  onChange={(event) => {
                    const period = GOAL_PERIODS.find((item) => item.value === event.target.value)?.value
                    if (period) onDraftChange({ ...draft, period })
                  }}
                  value={draft.period}
                >
                  {GOAL_PERIODS.map((period) => (
                    <option key={period.value} value={period.value}>{period.label}</option>
                  ))}
                </select>
              </label>
              <label>
                <span className="required-label">Hours <Icon name="required" size={11} /></span>
                <input
                  autoComplete="off"
                  autoFocus
                  inputMode="decimal"
                  onBlur={() => {
                    const minutes = parseDuration(draft.duration)
                    if (minutes !== null) onDraftChange({ ...draft, duration: formatDurationInput(minutes) })
                  }}
                  onChange={(event) => {
                    setDraftError('')
                    onDraftChange({ ...draft, duration: event.target.value })
                  }}
                  placeholder="h:mm"
                  required
                  type="text"
                  value={draft.duration}
                />
              </label>
              <label>
                Name
                <input
                  autoComplete="off"
                  maxLength={64}
                  onChange={(event) => onDraftChange({ ...draft, name: event.target.value })}
                  value={draft.name}
                />
              </label>
              {draftError && <p className="auth-error" role="alert">{draftError}</p>}
              <button className="auth-submit" disabled={saving} type="submit">
                {saving ? 'Saving…' : draft.goal ? 'Save changes' : 'Add goal'}
              </button>
            </form>
          </section>
        </div>
      )}
      {deletion && <DeleteDialog deletion={deletion} onClose={() => setDeletion(null)} />}
    </>
  )
}

function HoursPage({
  courses,
  onEditCourse,
  onNavigate,
  page,
}: {
  courses: Course[]
  onEditCourse: (course: Course) => void
  onNavigate: (page: WorkspacePage) => void
  page: 'hours' | 'goals'
}) {
  const [entries, setEntries] = useState<TimeEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<TimeEntryDraft | null>(null)
  const [dayFilter, setDayFilter] = useState('')
  // '' shows every topic, 'none' shows entries without one, otherwise a topic id.
  const [topicFilter, setTopicFilter] = useState('')
  const [saving, setSaving] = useState(false)
  const [draftError, setDraftError] = useState('')
  const [savedTopics, setTopics] = useState<TimeTopic[]>([])
  const [deletion, setDeletion] = useState<Deletion | null>(null)
  const [goals, setGoals] = useState<Goal[]>([])
  const [goalDraft, setGoalDraft] = useState<GoalDraft | null>(null)
  const [editingTopicId, setEditingTopicId] = useState<string | null>(null)
  const [topicsOpen, setTopicsOpen] = useState(false)
  const [topicName, setTopicName] = useState('')
  const [topicSaving, setTopicSaving] = useState(false)
  const [topicError, setTopicError] = useState('')

  useEffect(() => {
    let active = true
    void Promise.all([timeEntriesRequest(), timeTopicsRequest(), timeGoalsRequest()])
      .then(([entriesResult, topicsResult, goalsResult]) => {
        if (!active) return
        setEntries(entriesResult.entries ?? [])
        setTopics(topicsResult.topics ?? [])
        setGoals(goalsResult.goals ?? [])
      })
      .catch((requestError: unknown) => {
        if (active) setError(requestError instanceof Error ? requestError.message : 'Could not load time entries.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [])

  function openEditor(entry?: TimeEntry) {
    setDraftError('')
    setDraft(makeTimeEntryDraft(entry))
  }

  async function saveEntry(id: string | null, startedAt: number, endedAt: number | null, topicId: string | null) {
    const result = await timeEntriesRequest(id ? `/${encodeURIComponent(id)}` : '', {
      method: id ? 'PUT' : 'POST',
      body: { started_at: startedAt, ended_at: endedAt, topic_id: topicId },
    })
    const savedEntry = result.entry
    if (!savedEntry) throw new Error('The server did not return the saved time entry.')
    setEntries((current) => [
      savedEntry,
      ...current.filter((entry) => entry.id !== savedEntry.id),
    ].sort((a, b) => b.started_at - a.started_at))
  }

  async function submitEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft) return
    setSaving(true)
    setDraftError('')
    try {
      await saveEntry(
        draft.id,
        localTimestamp(draft.day, draft.start),
        draft.end ? localTimestamp(draftEndDay(draft), draft.end) : null,
        draft.topicId || null,
      )
      if (draft.day !== dayFilter) setDayFilter('')
      if ((draft.topicId || 'none') !== topicFilter) setTopicFilter('')
      setDraft(null)
    } catch (requestError) {
      setDraftError(requestError instanceof Error ? requestError.message : 'Could not save the time entry.')
    } finally {
      setSaving(false)
    }
  }

  async function endEntryNow(entry: TimeEntry) {
    setError('')
    try {
      await saveEntry(entry.id, entry.started_at, currentMinuteTimestamp(), entry.topic_id)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not end the time entry.')
    }
  }

  async function removeEntry(entry: TimeEntry) {
    setError('')
    try {
      await timeEntriesRequest(`/${encodeURIComponent(entry.id)}`, { method: 'DELETE' })
      setEntries((current) => current.filter((item) => item.id !== entry.id))
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not delete the time entry.')
    }
  }

  // Courses are topics too, and follow their course when it is renamed.
  const coursesById = new Map(courses.map((course) => [course.id, course]))
  const topicCourse = (topic: TimeTopic) => topic.course_id === null ? undefined : coursesById.get(topic.course_id)
  const topics = savedTopics
    .map((topic) => ({ ...topic, name: topicCourse(topic)?.name ?? topic.name }))
    .sort((a, b) => a.name.localeCompare(b.name))

  function editTopic(topic: TimeTopic | null) {
    setEditingTopicId(topic?.id ?? null)
    setTopicName(topic?.name ?? '')
    setTopicError('')
  }

  function openTopics() {
    editTopic(null)
    setTopicsOpen(true)
  }

  async function submitTopic(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setTopicSaving(true)
    setTopicError('')
    try {
      const { topic } = await timeTopicsRequest(editingTopicId ? `/${encodeURIComponent(editingTopicId)}` : '', {
        method: editingTopicId ? 'PUT' : 'POST',
        body: { name: topicName },
      })
      if (!topic) throw new Error('The server did not return the topic.')
      setTopics((current) => [
        ...current.filter((item) => item.id !== topic.id),
        topic,
      ].sort((a, b) => a.name.localeCompare(b.name)))
      editTopic(null)
    } catch (requestError) {
      setTopicError(requestError instanceof Error ? requestError.message : 'Could not save the topic.')
    } finally {
      setTopicSaving(false)
    }
  }

  async function removeTopic(topic: TimeTopic) {
    setTopicError('')
    try {
      await timeTopicsRequest(`/${encodeURIComponent(topic.id)}`, { method: 'DELETE' })
      setTopics((current) => current.filter((item) => item.id !== topic.id))
      if (topicFilter === topic.id) setTopicFilter('')
      if (editingTopicId === topic.id) editTopic(null)
      setGoals((current) => current
        .map((goal) => ({ ...goal, versions: goal.versions.filter((version) => version.topic_id !== topic.id) }))
        .filter((goal) => goal.versions.length > 0))
      setEntries((current) => current.map((entry) =>
        entry.topic_id === topic.id ? { ...entry, topic_id: null } : entry,
      ))
    } catch (requestError) {
      setTopicError(requestError instanceof Error ? requestError.message : 'Could not delete the topic.')
    }
  }

  const topicNames = new Map(topics.map((topic) => [topic.id, topic.name]))
  const visibleEntries = entries.filter((entry) =>
    (!dayFilter || localDateString(new Date(entry.started_at * 1000)) === dayFilter)
      && (!topicFilter || (entry.topic_id ?? 'none') === topicFilter),
  )
  const totalSeconds = visibleEntries.reduce(
    (total, entry) => total + (entry.ended_at === null ? 0 : entry.ended_at - entry.started_at),
    0,
  )

  return (
    <section className="dashboard hours-page">
      <div className="dashboard-heading">
        <h1>Hours</h1>
      </div>
      <div className="hours-bar">
        <nav aria-label="Hours" className="subpage-buttons">
          <button aria-current={page === 'hours' ? 'page' : undefined} onClick={() => onNavigate('hours')} type="button">Entries</button>
          <button aria-current={page === 'goals' ? 'page' : undefined} onClick={() => onNavigate('goals')} type="button">Goals</button>
        </nav>
        <div className="hours-actions">
          <button className="secondary-button" onClick={openTopics} type="button">Topics</button>
          {page === 'goals' ? (
            <button className="add-shortcut-button" onClick={() => setGoalDraft(makeGoalDraft())} type="button">
              <Icon name="plus" size={17} /> Add goal
            </button>
          ) : (
            <button className="add-shortcut-button" onClick={() => openEditor()} type="button">
              <Icon name="plus" size={17} /> Add hours
            </button>
          )}
        </div>
      </div>
      {error && <p className="global-error" role="alert">{error}</p>}
      {loading ? (
        <div className="shortcuts-message">Loading your hours…</div>
      ) : page === 'goals' ? (
        <GoalsView
          draft={goalDraft}
          entries={entries}
          goals={goals}
          onDraftChange={setGoalDraft}
          onGoalsChange={setGoals}
          topics={topics}
        />
      ) : (entries.length > 0 || !error) && (
        <>
          <div className="hours-filter">
            <label>
              Day
              <input onChange={(event) => setDayFilter(event.target.value)} type="date" value={dayFilter} />
            </label>
            {dayFilter && (
              <button className="text-action" onClick={() => setDayFilter('')} type="button">All days</button>
            )}
            {topics.length > 0 && (
              <label>
                Topic
                <select onChange={(event) => setTopicFilter(event.target.value)} value={topicFilter}>
                  <option value="">All topics</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>{topic.name}</option>
                  ))}
                  <option value="none">No topic</option>
                </select>
              </label>
            )}
            <span className="hours-total">Total: {formatDuration(totalSeconds)}</span>
          </div>
          {entries.length === 0 ? (
            <div className="empty-shortcuts">
              <span className="empty-shortcuts-icon"><Icon name="clock" size={22} /></span>
              <h2>No hours yet</h2>
            </div>
          ) : visibleEntries.length === 0 ? (
            <div className="shortcuts-message">No hours found.</div>
          ) : (
            <ul aria-label="Your time entries" className="hours-list">
              {visibleEntries.map((entry) => (
                <li className="hours-entry" key={entry.id}>
                  <div className="hours-entry-copy">
                    <div className="hours-entry-title">
                      <strong>{formatEntryDate(entry.started_at)}</strong>
                      {entry.topic_id && <span className="hours-entry-topic">{topicNames.get(entry.topic_id)}</span>}
                    </div>
                    <span>{formatEntryTimes(entry)}</span>
                  </div>
                  {entry.ended_at === null ? (
                    <button className="hours-end-button" onClick={() => void endEntryNow(entry)} type="button">
                      End now
                    </button>
                  ) : (
                    <span className="hours-entry-duration">{formatDuration(entry.ended_at - entry.started_at)}</span>
                  )}
                  <button
                    aria-label={`Edit entry from ${formatEntryDate(entry.started_at)}, ${formatEntryTimes(entry)}`}
                    className="calendar-item-button"
                    onClick={() => openEditor(entry)}
                    title="Edit"
                    type="button"
                  >
                    <Icon name="edit" size={15} />
                  </button>
                  <button
                    aria-label={`Delete entry from ${formatEntryDate(entry.started_at)}, ${formatEntryTimes(entry)}`}
                    className="calendar-item-button calendar-item-delete"
                    onClick={() => setDeletion({
                      title: `Delete ${formatEntryDate(entry.started_at)}, ${formatEntryTimes(entry)}?`,
                      onDelete: () => void removeEntry(entry),
                    })}
                    title="Delete"
                    type="button"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {draft && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setDraft(null)
          }}
        >
          <section aria-labelledby="hours-editor-title" aria-modal="true" className="auth-dialog" role="dialog">
            <button aria-label="Close" className="auth-close" onClick={() => setDraft(null)} type="button">×</button>
            <span className="university-icon"><Icon name="clock" size={19} /></span>
            <h1 id="hours-editor-title">{draft.id ? 'Edit hours' : 'Add hours'}</h1>
            <form className="auth-form" onSubmit={submitEntry}>
              <label>
                <span className="required-label">Day <Icon name="required" size={11} /></span>
                <input
                  max="9999-12-30"
                  min="1970-01-02"
                  onChange={(event) => setDraft({ ...draft, day: event.target.value })}
                  required
                  type="date"
                  value={draft.day}
                />
              </label>
              <div className="hours-form-times">
                <label>
                  <span className="required-label">Start <Icon name="required" size={11} /></span>
                  <input
                    autoFocus
                    onChange={(event) => setDraft({ ...draft, start: event.target.value })}
                    required
                    type="time"
                    value={draft.start}
                  />
                </label>
                <label>
                  End
                  <input
                    onChange={(event) => setDraft({ ...draft, end: event.target.value, extraDays: 0 })}
                    type="time"
                    value={draft.end}
                  />
                </label>
              </div>
              {draft.day && draft.start && draft.end && draftEndDay(draft) !== draft.day && (
                <p className="hours-form-note" role="status">Ends on {formatCalendarDate(draftEndDay(draft))}</p>
              )}
              <label className="course-select">
                Topic
                <select onChange={(event) => setDraft({ ...draft, topicId: event.target.value })} value={draft.topicId}>
                  <option value="">No topic</option>
                  {topics.map((topic) => (
                    <option key={topic.id} value={topic.id}>{topic.name}</option>
                  ))}
                </select>
              </label>
              {draftError && <p className="auth-error" role="alert">{draftError}</p>}
              <button className="auth-submit" disabled={saving} type="submit">
                {saving ? 'Saving…' : draft.id ? 'Save changes' : 'Add hours'}
              </button>
            </form>
          </section>
        </div>
      )}

      {topicsOpen && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setTopicsOpen(false)
          }}
        >
          <section aria-labelledby="hours-topics-title" aria-modal="true" className="auth-dialog" role="dialog">
            <button aria-label="Close" className="auth-close" onClick={() => setTopicsOpen(false)} type="button">×</button>
            <span className="university-icon"><Icon name="clock" size={19} /></span>
            <h1 id="hours-topics-title">Topics</h1>
            <form className="auth-form" onSubmit={submitTopic}>
              <label>
                <span className="required-label">Name <Icon name="required" size={11} /></span>
                <input
                  autoFocus
                  maxLength={64}
                  onChange={(event) => setTopicName(event.target.value)}
                  required
                  value={topicName}
                />
              </label>
              {topicError && <p className="auth-error" role="alert">{topicError}</p>}
              <button className="auth-submit" disabled={topicSaving} type="submit">
                {topicSaving ? 'Saving…' : editingTopicId ? 'Save changes' : 'Add topic'}
              </button>
            </form>
            {topics.length > 0 && (
              <ul aria-label="Your topics" className="hours-topics">
                {topics.map((topic) => (
                  <li key={topic.id}>
                    {topicCourse(topic) && (
                      <i className="course-event-color" style={{ backgroundColor: topicCourse(topic)?.color }} title="Course" />
                    )}
                    <span>{topic.name}</span>
                    <button
                      aria-label={`Edit ${topic.name}`}
                      className="calendar-item-button"
                      onClick={() => {
                        const course = topicCourse(topic)
                        if (course) onEditCourse(course)
                        else editTopic(topic)
                      }}
                      title="Edit"
                      type="button"
                    >
                      <Icon name="edit" size={15} />
                    </button>
                    {topic.course_id === null && (
                      <button
                        aria-label={`Delete ${topic.name}`}
                        className="calendar-item-button calendar-item-delete"
                        onClick={() => setDeletion({
                          title: `Delete ${topic.name}?`,
                          detail: goals.some((goal) => goal.versions.some((version) => version.topic_id === topic.id))
                              ? 'Its goals will be deleted. Its hours will be kept.'
                              : 'Its hours will be kept.',
                          onDelete: () => void removeTopic(topic),
                        })}
                        title="Delete"
                        type="button"
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
      {deletion && <DeleteDialog deletion={deletion} onClose={() => setDeletion(null)} />}
    </section>
  )
}

const GRADE_DATE_FORMAT: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' }

function gradeDate(grade: Grade): string {
  return grade.grade_date ? formatCalendarDate(grade.grade_date, GRADE_DATE_FORMAT) : ''
}

// Unnamed grades are identified by their date.
function gradeTitle(grade: Grade): string {
  return grade.name || gradeDate(grade) || 'No name'
}

function gradeDetails(grade: Grade): string {
  return grade.name ? gradeDate(grade) : ''
}

function findCourse(courses: Course[], name: string): Course | undefined {
  const wanted = name.trim().toLowerCase()
  return courses.find((course) => course.name.toLowerCase() === wanted)
}

// Type to find a course, or to add one that does not exist yet.
function CourseField({
  courses,
  newCourse,
  onChange,
  onNewCourse,
  required,
  value,
}: {
  courses: Course[]
  newCourse: string
  onChange: (value: string) => void
  onNewCourse: (name: string) => void
  required: boolean
  value: string
}) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const text = value.trim()
  const exact = findCourse(courses, text)
  const matches = exact ? courses : courses.filter((course) => course.name.toLowerCase().includes(text.toLowerCase()))
  const options = [
    ...matches.map((course) => ({ key: course.id, name: course.name, color: course.color, isNew: false })),
    ...(text && !exact ? [{ key: 'new', name: text, color: '', isNew: true }] : []),
  ]
  const listOpen = open && options.length > 0

  function choose(option: { name: string; isNew: boolean }) {
    onChange(option.name)
    if (option.isNew) onNewCourse(option.name)
    setOpen(false)
    setActive(-1)
  }

  function handleKey(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive((current) => (Math.max(current, step === 1 ? -1 : 0) + step + options.length) % Math.max(options.length, 1))
    } else if (event.key === 'Enter' && listOpen && options[active]) {
      event.preventDefault()
      choose(options[active])
    } else if (event.key === 'Escape') {
      setOpen(false)
    }
  }

  return (
    <div className="course-field">
      <label htmlFor="course-field-input">
        <span className="required-label">Course {required && <Icon name="required" size={11} />}</span>
      </label>
      <input
        aria-activedescendant={listOpen && options[active] ? `course-option-${options[active].key}` : undefined}
        aria-autocomplete="list"
        aria-controls="course-field-options"
        aria-expanded={listOpen}
        autoComplete="off"
        id="course-field-input"
        maxLength={64}
        onBlur={() => setOpen(false)}
        onChange={(event) => {
          onChange(event.target.value)
          setOpen(true)
          setActive(event.target.value.trim() ? 0 : -1)
        }}
        onClick={() => setOpen(true)}
        onFocus={() => setOpen(true)}
        onKeyDown={handleKey}
        required={required}
        role="combobox"
        value={value}
      />
      {listOpen && (
        <ul id="course-field-options" role="listbox">
          {options.map((option, index) => (
            <li
              aria-selected={index === active}
              id={`course-option-${option.key}`}
              key={option.key}
              onClick={() => choose(option)}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setActive(index)}
              role="option"
            >
              {option.isNew
                ? <><Icon name="plus" size={13} /><span>Add “{option.name}”</span></>
                : <><span className="course-event-color" style={{ backgroundColor: option.color }} /><span>{option.name}</span></>}
            </li>
          ))}
        </ul>
      )}
      {newCourse && newCourse === text && !exact && <span className="course-field-new">New course</span>}
    </div>
  )
}

function GradeEditor({
  courses,
  initial,
  onAddCourse,
  onClose,
  onSaved,
}: {
  courses: Course[]
  initial: GradeEditorState
  onAddCourse: (name: string) => Promise<Course>
  onClose: () => void
  onSaved: (grade: Grade) => void
}) {
  const { grade } = initial
  const [score, setScore] = useState(grade?.grade == null ? '' : formatGrade(grade.grade))
  const [date, setDate] = useState(grade?.grade_date ?? '')
  const [courseName, setCourseName] = useState(courses.find((course) => course.id === initial.courseId)?.name ?? '')
  const [newCourse, setNewCourse] = useState('')
  const [name, setName] = useState(grade?.name ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  // Grades of a deleted course can stay without one.
  const courseRequired = !grade || grade.course_id !== null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const gradeValue = score.trim() ? parseGrade(score) : null
    if (score.trim() && gradeValue === null) {
      setError('Enter a grade from 0 to 20, such as 14.5.')
      return
    }
    const typedCourse = courseName.trim()
    let course = findCourse(courses, typedCourse)
    if (!course && (typedCourse ? newCourse !== typedCourse : courseRequired)) {
      setError(typedCourse ? `Choose a course or add “${typedCourse}”.` : 'Choose a course.')
      return
    }
    setSaving(true)
    setError('')
    try {
      if (!course && typedCourse) course = await onAddCourse(typedCourse)
      const { grade: saved } = await gradesRequest(grade ? `/${encodeURIComponent(grade.id)}` : '', {
        method: grade ? 'PUT' : 'POST',
        body: { course_id: course?.id ?? null, name, grade: gradeValue, grade_date: date || null },
      })
      if (!saved) throw new Error('The server did not return the grade.')
      onSaved(saved)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not save the grade.')
      setSaving(false)
    }
  }

  return (
    <div
      className="auth-overlay"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <section aria-labelledby="grade-editor-title" aria-modal="true" className="auth-dialog" role="dialog">
        <button aria-label="Close" className="auth-close" onClick={onClose} type="button">×</button>
        <span className="university-icon"><Icon name="grade" size={19} /></span>
        <h1 id="grade-editor-title">{grade ? 'Edit grade' : 'Add grade'}</h1>
        <form className="auth-form" onSubmit={submit}>
          <div className="hours-form-times">
            <label>
              Grade
              <input
                autoComplete="off"
                autoFocus
                onBlur={() => {
                  const value = parseGrade(score)
                  if (value !== null) setScore(formatGrade(value))
                }}
                onChange={(event) => {
                  setError('')
                  setScore(event.target.value)
                }}
                placeholder="0–20"
                value={score}
              />
            </label>
            <label>
              Date
              <input onChange={(event) => setDate(event.target.value)} type="date" value={date} />
            </label>
          </div>
          <CourseField
            courses={courses}
            newCourse={newCourse}
            onChange={(value) => {
              setError('')
              setCourseName(value)
            }}
            onNewCourse={setNewCourse}
            required={courseRequired}
            value={courseName}
          />
          <label>
            Name
            <input autoComplete="off" maxLength={120} onChange={(event) => setName(event.target.value)} value={name} />
          </label>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="auth-submit" disabled={saving} type="submit">
            {saving ? 'Saving…' : grade ? 'Save changes' : 'Add grade'}
          </button>
        </form>
      </section>
    </div>
  )
}

// Floats over the list, so opening it moves nothing.
function FilterMenu({ active, children }: { active: number; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const menuRef = useCloseOutside(open, () => setOpen(false))
  const buttonRef = useRef<HTMLButtonElement>(null)

  return (
    <div
      className="filter-menu"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        setOpen(false)
        buttonRef.current?.focus()
      }}
      ref={menuRef}
    >
      <button
        aria-controls="filter-menu-panel"
        aria-expanded={open}
        className="secondary-button dropdown-button"
        onClick={() => setOpen((current) => !current)}
        ref={buttonRef}
        type="button"
      >
        Filters{active > 0 && ` (${active})`}
        <Icon name="chevron" size={15} />
      </button>
      {open && <div className="hours-filter filter-menu-panel" id="filter-menu-panel">{children}</div>}
    </div>
  )
}

type GradeFilters = {
  course: string
  result: string
  from: string
  to: string
}

const NO_GRADE_FILTERS: GradeFilters = { course: '', result: '', from: '', to: '' }

function matchesGradeFilters(grade: Grade, { course, result, from, to }: GradeFilters): boolean {
  const gradeResult = grade.grade === null ? 'none' : grade.grade >= PASSING_GRADE ? 'passed' : 'failed'
  return (!course || (grade.course_id ?? 'none') === course)
    && (!result || gradeResult === result)
    && (!from || (grade.grade_date !== null && grade.grade_date >= from))
    && (!to || (grade.grade_date !== null && grade.grade_date <= to))
}

function GradesPage({
  courses,
  error,
  filters,
  grades,
  loading,
  onAdd,
  onAddCourse,
  onDelete,
  onDeleteCourse,
  onEdit,
  onEditCourse,
  onFiltersChange,
}: {
  courses: Course[]
  error: string
  filters: GradeFilters
  grades: Grade[]
  loading: boolean
  onAdd: (courseId?: string) => void
  onAddCourse: () => void
  onDelete: (grade: Grade) => void
  onDeleteCourse: (course: Course) => void
  onEdit: (grade: Grade) => void
  onEditCourse: (course: Course) => void
  onFiltersChange: (filters: GradeFilters) => void
}) {
  const { course: courseFilter, result: resultFilter, from: fromFilter, to: toFilter } = filters
  const changeFilter = (change: Partial<GradeFilters>) => onFiltersChange({ ...filters, ...change })
  const filtersGrades = Boolean(resultFilter || fromFilter || toFilter)
  const visibleGrades = grades.filter((grade) => matchesGradeFilters(grade, filters))
  const hasUnassigned = grades.some((grade) => grade.course_id === null)
  // Courses without grades stay visible unless a filter looks for specific grades.
  const groups = [...courses, null]
    .filter((course) => !courseFilter || (course?.id ?? 'none') === courseFilter)
    .map((course) => ({ course, grades: visibleGrades.filter((grade) => grade.course_id === (course?.id ?? null)) }))
    .filter((group) => group.grades.length > 0 || (group.course && !filtersGrades))

  return (
    <section className="dashboard grades-page">
      <div className="dashboard-heading">
        <h1>Grades</h1>
      </div>
      <div className="hours-bar">
        <FilterMenu active={Object.values(filters).filter(Boolean).length}>
          <label>
            Course
            <select onChange={(event) => changeFilter({ course: event.target.value })} value={courseFilter}>
              <option value="">Any</option>
              {courses.map((course) => (
                <option key={course.id} value={course.id}>{course.name}</option>
              ))}
              {hasUnassigned && <option value="none">No course</option>}
            </select>
          </label>
          <label>
            Result
            <select onChange={(event) => changeFilter({ result: event.target.value })} value={resultFilter}>
              <option value="">Any</option>
              <option value="passed">Passed</option>
              <option value="failed">Failed</option>
              <option value="none">No grade</option>
            </select>
          </label>
          <label>
            From
            <input onChange={(event) => changeFilter({ from: event.target.value })} type="date" value={fromFilter} />
          </label>
          <label>
            To
            <input onChange={(event) => changeFilter({ to: event.target.value })} type="date" value={toFilter} />
          </label>
          {(courseFilter || filtersGrades) && (
            <button
              className="text-action"
              onClick={() => onFiltersChange(NO_GRADE_FILTERS)}
              type="button"
            >
              Clear
            </button>
          )}
        </FilterMenu>
        <div className="hours-actions">
          <button className="secondary-button" onClick={onAddCourse} type="button">Add course</button>
          <button className="add-shortcut-button" disabled={loading} onClick={() => onAdd()} type="button">
            <Icon name="plus" size={17} /> Add grade
          </button>
        </div>
      </div>
      {error && <p className="global-error" role="alert">{error}</p>}
      {loading ? (
        <div className="shortcuts-message">Loading your grades…</div>
      ) : groups.length === 0 ? (!error && (courses.length === 0 && grades.length === 0 ? (
        <div className="empty-shortcuts">
          <span className="empty-shortcuts-icon"><Icon name="grade" size={22} /></span>
          <h2>No grades yet</h2>
        </div>
      ) : (
        <div className="shortcuts-message">No grades found.</div>
      ))) : groups.map(({ course, grades: courseGrades }) => (
        <section aria-label={course?.name ?? 'No course'} className="grade-group" key={course?.id ?? 'none'}>
          <div className="grade-group-heading">
            {course && <span className="course-event-color" style={{ backgroundColor: course.color }} />}
            <h2>{course?.name ?? 'No course'}</h2>
            {course && (
              <>
                <button aria-label={`Edit course ${course.name}`} className="calendar-item-button" onClick={() => onEditCourse(course)} title="Edit course" type="button">
                  <Icon name="edit" size={15} />
                </button>
                <button aria-label={`Add grade to ${course.name}`} className="calendar-item-button" onClick={() => onAdd(course.id)} title="Add grade" type="button">
                  <Icon name="plus" size={16} />
                </button>
                <button aria-label={`Delete course ${course.name}`} className="calendar-item-button calendar-item-delete" onClick={() => onDeleteCourse(course)} title="Delete course" type="button">
                  <Icon name="trash" size={15} />
                </button>
              </>
            )}
          </div>
          {courseGrades.length === 0 ? <p className="grade-group-empty">No grades yet</p> : (
            <ul className="hours-list">
              {courseGrades.map((grade) => (
                <li className="hours-entry" key={grade.id}>
                  <div className="hours-entry-copy">
                    <strong className="grade-name">{gradeTitle(grade)}</strong>
                    {gradeDetails(grade) && <span>{gradeDetails(grade)}</span>}
                  </div>
                  {grade.grade === null ? (
                    <button aria-label={`Set grade for ${gradeTitle(grade)}`} className="hours-end-button" onClick={() => onEdit(grade)} type="button">
                      Set grade
                    </button>
                  ) : (
                    <span className="hours-entry-duration">{formatGrade(grade.grade)}</span>
                  )}
                  <button aria-label={`Edit ${gradeTitle(grade)}`} className="calendar-item-button" onClick={() => onEdit(grade)} title="Edit" type="button">
                    <Icon name="edit" size={15} />
                  </button>
                  <button
                    aria-label={`Delete ${gradeTitle(grade)}`}
                    className="calendar-item-button calendar-item-delete"
                    onClick={() => onDelete(grade)}
                    title="Delete"
                    type="button"
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </section>
  )
}

function App() {
  const [user, setUser] = useState<User | null>(() => readCachedUser())
  const [activePage, setActivePage] = useState<WorkspacePage>(() => workspacePageFromPath(window.location.pathname))
  const activePageRef = useRef(activePage)
  const [selectedCourseId, setSelectedCourseId] = useState<string | null>(() => courseIdFromPath(window.location.pathname))
  const [authChecked, setAuthChecked] = useState(false)
  const [mode, setMode] = useState<AuthMode>('login')
  const [username, setUsername] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [shortcuts, setShortcuts] = useState<Shortcut[]>([])
  const [courses, setCourses] = useState<Course[]>([])
  const [deletion, setDeletion] = useState<Deletion | null>(null)
  const [coursesLoading, setCoursesLoading] = useState(true)
  const [grades, setGrades] = useState<Grade[]>([])
  const [gradesLoading, setGradesLoading] = useState(true)
  const [gradesError, setGradesError] = useState('')
  const [gradeFilters, setGradeFilters] = useState(NO_GRADE_FILTERS)
  const [gradeEditor, setGradeEditor] = useState<GradeEditorState | null>(null)
  const [courseError, setCourseError] = useState('')
  const [courseEditorOpen, setCourseEditorOpen] = useState(false)
  const [editingCourseId, setEditingCourseId] = useState<string | null>(null)
  const [courseNameDraft, setCourseNameDraft] = useState('')
  const [courseColorDraft, setCourseColorDraft] = useState(randomColor)
  const [courseSaving, setCourseSaving] = useState(false)
  const [notes, setNotes] = useState<Note[]>([])
  const [noteCourseId, setNoteCourseId] = useState('')
  const [tasks, setTasks] = useState<Task[]>([])
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([])
  const [shortcutsLoading, setShortcutsLoading] = useState(() => user !== null)
  const [notesLoading, setNotesLoading] = useState(() => user !== null)
  const [tasksLoading, setTasksLoading] = useState(() => user !== null)
  const [calendarLoading, setCalendarLoading] = useState(() => user !== null)
  const [notesError, setNotesError] = useState('')
  const [tasksError, setTasksError] = useState('')
  const [taskDraft, setTaskDraft] = useState('')
  const [taskSaving, setTaskSaving] = useState(false)
  const [calendarError, setCalendarError] = useState('')
  const [calendarEditorOpen, setCalendarEditorOpen] = useState(false)
  const [calendarSaving, setCalendarSaving] = useState(false)
  const [calendarEditorError, setCalendarEditorError] = useState('')
  const [editingCalendarEventId, setEditingCalendarEventId] = useState<string | null>(null)
  const [calendarDraft, setCalendarDraft] = useState<CalendarEventDraft>(() => makeCalendarDraft(localDateString(new Date())))
  const [calendarToday] = useState(() => localDateString(new Date()))
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const today = parseLocalDate(calendarToday)
    return new Date(today.getFullYear(), today.getMonth(), 1)
  })
  const [selectedCalendarDate, setSelectedCalendarDate] = useState(calendarToday)
  const [notificationDropdownOpen, setNotificationDropdownOpen] = useState(false)
  const [noteEditorOpen, setNoteEditorOpen] = useState(false)
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null)
  const [noteTitle, setNoteTitle] = useState('')
  const [noteContent, setNoteContent] = useState('')
  const [notePinned, setNotePinned] = useState(false)
  const [noteSaving, setNoteSaving] = useState(false)
  const [noteEditorError, setNoteEditorError] = useState('')
  const [search, setSearch] = useState('')
  const [shortcutOpen, setShortcutOpen] = useState(false)
  const [shortcutName, setShortcutName] = useState('')
  const [shortcutUrl, setShortcutUrl] = useState('')
  const [shortcutCourseId, setShortcutCourseId] = useState('')
  const [editingShortcutId, setEditingShortcutId] = useState<string | null>(null)
  const [shortcutError, setShortcutError] = useState('')
  const [shortcutSubmitting, setShortcutSubmitting] = useState(false)
  const [universityTokenOpen, setUniversityTokenOpen] = useState(false)
  const [dashboardError, setDashboardError] = useState('')
  const [universityTokenStatus, setUniversityTokenStatus] = useState<UniversityTokenStatus>({
    enabled: false,
    saved: false,
    updated_at: null,
  })
  const [universityToken, setUniversityToken] = useState('')
  const [universityTokenBusy, setUniversityTokenBusy] = useState(false)
  const [universityTokenError, setUniversityTokenError] = useState('')
  const [universityTokenMessage, setUniversityTokenMessage] = useState('')

  useEffect(() => {
    let active = true
    const handlePopState = () => {
      const page = workspacePageFromPath(window.location.pathname)
      activePageRef.current = page
      setActivePage(page)
      setSelectedCourseId(courseIdFromPath(window.location.pathname))
    }
    window.addEventListener('popstate', handlePopState)

    async function restoreSession() {
      try {
        const { user: currentUser } = await authRequest('me')
        if (!active) return
        setUser(currentUser ?? null)
        cacheUser(currentUser ?? null)
        const destination = currentUser
          ? ['/', '/notes', '/calendar', '/hours', '/hours/goals', '/grades', '/notifications', '/courses'].includes(window.location.pathname)
            || window.location.pathname.startsWith('/courses/')
            ? window.location.pathname
            : '/'
          : '/login'
        if (window.location.pathname !== destination) {
          window.history.replaceState(null, '', destination)
        }
        const destinationPage = workspacePageFromPath(destination)
        activePageRef.current = destinationPage
        setActivePage(destinationPage)
        setSelectedCourseId(courseIdFromPath(destination))
        if (currentUser) {
          setCoursesLoading(true)
          try {
            const result = await coursesRequest()
            if (active) {
              const nextCourses = result.courses ?? []
              setCourses(nextCourses)
              setSelectedCourseId((current) =>
                current === 'all' || current === 'unassigned'
                  ? current
                  : current && nextCourses.some((course) => course.id === current) ? current : null,
              )
            }
          } catch (requestError) {
            if (active) {
              setCourseError(requestError instanceof Error ? requestError.message : 'Could not load courses.')
            }
          } finally {
            if (active) setCoursesLoading(false)
          }
          setShortcutsLoading(true)
          try {
            const result = await shortcutsRequest()
            if (active) setShortcuts(result.shortcuts ?? [])
          } catch (requestError) {
            if (active) {
              setDashboardError(requestError instanceof Error ? requestError.message : 'Could not load shortcuts.')
            }
          }
          setNotesLoading(true)
          try {
            const result = await notesRequest()
            if (active) setNotes(result.notes ?? [])
          } catch (requestError) {
            if (active) {
              setNotesError(requestError instanceof Error ? requestError.message : 'Could not load notes.')
            }
          } finally {
            if (active) setNotesLoading(false)
          }
          setTasksLoading(true)
          try {
            const result = await tasksRequest()
            if (active) setTasks(result.tasks ?? [])
          } catch (requestError) {
            if (active) {
              setTasksError(requestError instanceof Error ? requestError.message : 'Could not load tasks.')
            }
          } finally {
            if (active) setTasksLoading(false)
          }
          setCalendarLoading(true)
          try {
            const result = await calendarEventsRequest()
            if (active) setCalendarEvents(result.events ?? [])
          } catch (requestError) {
            if (active) {
              setCalendarError(requestError instanceof Error ? requestError.message : 'Could not load calendar events.')
            }
          } finally {
            if (active) setCalendarLoading(false)
          }
          try {
            const tokenStatus = await universityTokenRequest()
            if (active) setUniversityTokenStatus(tokenStatus)
          } catch (requestError) {
            if (active) {
              setUniversityTokenError(
                requestError instanceof Error ? requestError.message : 'Could not check the university token.',
              )
            }
          }
        }
      } catch (requestError) {
        if (active) {
          const message = requestError instanceof Error
            ? `Could not verify your session: ${requestError.message}`
            : 'Could not verify your session.'
          setUser(null)
          cacheUser(null)
          setMode('login')
          if (window.location.pathname !== '/login') {
            window.history.replaceState(null, '', '/login')
          }
          setError(message)
        }
      } finally {
        if (active) {
          setShortcutsLoading(false)
          setNotesLoading(false)
          setTasksLoading(false)
          setCalendarLoading(false)
          setCoursesLoading(false)
          setAuthChecked(true)
        }
      }
    }

    void restoreSession()

    return () => {
      active = false
      window.removeEventListener('popstate', handlePopState)
    }
  }, [])

  const userId = user?.id
  useEffect(() => {
    if (!authChecked || !userId) return
    let active = true
    gradesRequest()
      .then((result) => {
        if (active) setGrades(result.grades ?? [])
      })
      .catch((requestError: unknown) => {
        if (active) setGradesError(requestError instanceof Error ? requestError.message : 'Could not load grades.')
      })
      .finally(() => {
        if (active) setGradesLoading(false)
      })
    return () => {
      active = false
      setGrades([])
      setGradesError('')
      setGradesLoading(true)
      setGradeEditor(null)
    }
  }, [authChecked, userId])

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setSubmitting(true)

    try {
      const payload = mode === 'register'
        ? { username, email, password }
        : { email, password }
      const result = await authRequest(mode, payload)
      if (!result.user) throw new Error('The server did not return an account.')
      setUser(result.user)
      cacheUser(result.user)
      setDashboardError('')
      setShortcutsLoading(true)
      setNotesLoading(true)
      setTasksLoading(true)
      setCalendarLoading(true)
      setCoursesLoading(true)
      try {
        const courseResult = await coursesRequest()
        setCourses(courseResult.courses ?? [])
        setCourseError('')
      } catch (requestError) {
        setCourseError(requestError instanceof Error ? requestError.message : 'Could not load courses.')
      } finally {
        setCoursesLoading(false)
      }
      try {
        const shortcutResult = await shortcutsRequest()
        setShortcuts(shortcutResult.shortcuts ?? [])
      } catch (requestError) {
        setDashboardError(requestError instanceof Error ? requestError.message : 'Could not load shortcuts.')
      }
      try {
        const noteResult = await notesRequest()
        setNotes(noteResult.notes ?? [])
        setNotesError('')
      } catch (requestError) {
        setNotesError(requestError instanceof Error ? requestError.message : 'Could not load notes.')
      } finally {
        setNotesLoading(false)
      }
      try {
        const taskResult = await tasksRequest()
        setTasks(taskResult.tasks ?? [])
        setTasksError('')
      } catch (requestError) {
        setTasksError(requestError instanceof Error ? requestError.message : 'Could not load tasks.')
      } finally {
        setTasksLoading(false)
      }
      try {
        const calendarResult = await calendarEventsRequest()
        setCalendarEvents(calendarResult.events ?? [])
        setCalendarError('')
      } catch (requestError) {
        setCalendarError(requestError instanceof Error ? requestError.message : 'Could not load calendar events.')
      } finally {
        setCalendarLoading(false)
      }
      try {
        setUniversityTokenStatus(await universityTokenRequest())
        setUniversityTokenError('')
      } catch (requestError) {
        setUniversityTokenError(
          requestError instanceof Error ? requestError.message : 'Could not check the university token.',
        )
      }
      setPassword('')
      if (window.location.pathname !== '/') {
        window.history.replaceState(null, '', '/')
      }
      activePageRef.current = 'dashboard'
      setActivePage('dashboard')
      setNotificationDropdownOpen(false)
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : 'Authentication failed.'
      setError(message)
    } finally {
      setSubmitting(false)
      setShortcutsLoading(false)
    }
  }

  async function logout() {
    setError('')
    try {
      await authRequest('logout', {})
      setUser(null)
      cacheUser(null)
      setMode('login')
      if (window.location.pathname !== '/login') {
        window.history.replaceState(null, '', '/login')
      }
      setShortcuts([])
      setCourses([])
      setSelectedCourseId(null)
      setNotes([])
      setTasks([])
      setCalendarEvents([])
      setTaskDraft('')
      setSearch('')
      setUniversityTokenStatus({ enabled: false, saved: false, updated_at: null })
      setUniversityToken('')
      setUniversityTokenError('')
      setUniversityTokenMessage('')
      activePageRef.current = 'dashboard'
      setActivePage('dashboard')
      setNotificationDropdownOpen(false)
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'Could not log out.')
    }
  }

  function openCourseEditor(course?: Course) {
    setEditingCourseId(course?.id ?? null)
    setCourseNameDraft(course?.name ?? '')
    setCourseColorDraft(course?.color ?? randomColor())
    setCourseError('')
    setCourseEditorOpen(true)
  }

  async function submitCourse(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCourseSaving(true)
    setCourseError('')
    try {
      const result = await coursesRequest(
        editingCourseId ? `/${encodeURIComponent(editingCourseId)}` : '',
        {
          method: editingCourseId ? 'PUT' : 'POST',
          body: { name: courseNameDraft, color: courseColorDraft },
        },
      )
      const savedCourse = result.course
      if (!savedCourse) throw new Error('The server did not return the saved course.')
      setCourses((current) => [
        ...current.filter((course) => course.id !== savedCourse.id),
        savedCourse,
      ].sort((a, b) => a.name.localeCompare(b.name)))
      if (!editingCourseId) setGradeFilters(NO_GRADE_FILTERS)
      setCourseEditorOpen(false)
    } catch (requestError) {
      setCourseError(requestError instanceof Error ? requestError.message : 'Could not save the course.')
    } finally {
      setCourseSaving(false)
    }
  }

  function openGradeEditor(grade?: Grade, courseId = selectedCourseForItems) {
    setGradeEditor({ grade: grade ?? null, courseId: (grade ? grade.course_id : courseId) ?? '' })
  }

  async function createCourse(name: string): Promise<Course> {
    const { course } = await coursesRequest('', {
      method: 'POST',
      body: { name, color: randomColor() },
    })
    if (!course) throw new Error('The server did not return the saved course.')
    setCourses((current) => [...current, course].sort((a, b) => a.name.localeCompare(b.name)))
    return course
  }

  function saveGrade(grade: Grade) {
    if (!matchesGradeFilters(grade, gradeFilters)) setGradeFilters(NO_GRADE_FILTERS)
    setGrades((current) => [...current.filter((item) => item.id !== grade.id), grade].sort((a, b) =>
      (a.grade_date ?? '9999').localeCompare(b.grade_date ?? '9999') || a.id.localeCompare(b.id),
    ))
    setGradeEditor(null)
  }

  async function removeGrade(grade: Grade) {
    setGradesError('')
    try {
      await gradesRequest(`/${encodeURIComponent(grade.id)}`, { method: 'DELETE' })
      setGrades((current) => current.filter((item) => item.id !== grade.id))
    } catch (requestError) {
      setGradesError(requestError instanceof Error ? requestError.message : 'Could not delete the grade.')
    }
  }

  function confirmCourseDeletion(course: Course) {
    setDeletion({
      title: `Delete ${course.name}?`,
      detail: 'Its notes, websites, calendar items, and grades will be kept.',
      onDelete: () => void removeCourse(course),
    })
  }

  async function removeCourse(course: Course) {
    setCourseError('')
    try {
      await coursesRequest(`/${encodeURIComponent(course.id)}`, { method: 'DELETE' })
      setCourses((current) => current.filter((item) => item.id !== course.id))
      setShortcuts((current) => current.map((item) =>
        item.course_id === course.id ? { ...item, course_id: null } : item,
      ))
      setNotes((current) => current.map((item) =>
        item.course_id === course.id ? { ...item, course_id: null } : item,
      ))
      setCalendarEvents((current) => current.map((item) =>
        item.course_id === course.id ? { ...item, course_id: null } : item,
      ))
      setGrades((current) => current.map((item) =>
        item.course_id === course.id ? { ...item, course_id: null } : item,
      ))
      setGradeFilters((current) => current.course === course.id ? NO_GRADE_FILTERS : current)
      if (selectedCourseId === course.id) {
        setSelectedCourseId(null)
        if (window.location.pathname !== '/courses') {
          window.history.replaceState(null, '', '/courses')
        }
      }
    } catch (requestError) {
      setCourseError(requestError instanceof Error ? requestError.message : 'Could not delete the course.')
    }
  }

  function openCourse(course: Course) {
    const path = `/courses/${encodeURIComponent(course.id)}`
    if (window.location.pathname !== path) window.history.pushState(null, '', path)
    setSelectedCourseId(course.id)
    setActivePage('courses')
  }

  function showCourseList() {
    if (window.location.pathname !== '/courses') window.history.pushState(null, '', '/courses')
    setSelectedCourseId(null)
  }

  function openUnassignedMaterials() {
    const path = '/courses/unassigned'
    if (window.location.pathname !== path) window.history.pushState(null, '', path)
    setSelectedCourseId('unassigned')
    setActivePage('courses')
  }

  function openAllMaterials() {
    const path = '/courses/all'
    if (window.location.pathname !== path) window.history.pushState(null, '', path)
    setSelectedCourseId('all')
    setActivePage('courses')
  }

  async function submitShortcut(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setShortcutError('')
    setShortcutSubmitting(true)
    try {
      const result = await shortcutsRequest(
        editingShortcutId ? `/${encodeURIComponent(editingShortcutId)}` : '',
        {
          method: editingShortcutId ? 'PUT' : 'POST',
          body: { name: shortcutName, url: shortcutUrl, course_id: shortcutCourseId || null },
        },
      )
      const savedShortcut = result.shortcut
      if (!savedShortcut) throw new Error('The server did not return the shortcut.')
      if (editingShortcutId) {
        setShortcuts((current) => current.map((shortcut) =>
          shortcut.id === savedShortcut.id ? savedShortcut : shortcut,
        ))
      } else {
        setShortcuts((current) => [...current, savedShortcut])
      }
      setShortcutName('')
      setShortcutUrl('')
      setEditingShortcutId(null)
      setShortcutOpen(false)
    } catch (requestError) {
      setShortcutError(requestError instanceof Error ? requestError.message : 'Could not save shortcut.')
    } finally {
      setShortcutSubmitting(false)
    }
  }

  async function removeShortcut(id: string) {
    setDashboardError('')
    try {
      await shortcutsRequest(`/${encodeURIComponent(id)}`, { method: 'DELETE' })
      setShortcuts((current) => current.filter((shortcut) => shortcut.id !== id))
    } catch (requestError) {
      setDashboardError(requestError instanceof Error ? requestError.message : 'Could not remove shortcut.')
    }
  }

  function openShortcutEditor(shortcut?: Shortcut) {
    setShortcutError('')
    setEditingShortcutId(shortcut?.id ?? null)
    setShortcutName(shortcut?.name ?? '')
    setShortcutUrl(shortcut?.url ?? '')
    setShortcutCourseId(shortcut?.course_id ?? selectedCourseForItems ?? '')
    setShortcutOpen(true)
  }

  function openNoteEditor(note?: Note) {
    setEditingNoteId(note?.id ?? null)
    setNoteTitle(note?.title ?? '')
    setNoteContent(note?.content ?? '')
    setNotePinned(note?.pinned ?? false)
    setNoteCourseId(note?.course_id ?? selectedCourseForItems ?? '')
    setNoteEditorError('')
    setNoteEditorOpen(true)
  }

  async function submitNote(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setNoteSaving(true)
    setNoteEditorError('')
    try {
      const body = {
        title: noteTitle,
        content: noteContent,
        pinned: notePinned,
        course_id: noteCourseId || null,
      }
      const result = await notesRequest(
        editingNoteId ? `/${encodeURIComponent(editingNoteId)}` : '',
        { method: editingNoteId ? 'PUT' : 'POST', body },
      )
      const savedNote = result.note
      if (!savedNote) throw new Error('The server did not return the saved note.')
      setNotes((current) => [
        savedNote,
        ...current.filter((note) => note.id !== savedNote.id),
      ].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at - a.updated_at))
      setNoteEditorOpen(false)
    } catch (requestError) {
      setNoteEditorError(requestError instanceof Error ? requestError.message : 'Could not save the note.')
    } finally {
      setNoteSaving(false)
    }
  }

  async function toggleNotePin(note: Note) {
    setNotesError('')
    try {
      const result = await notesRequest(`/${encodeURIComponent(note.id)}`, {
        method: 'PUT',
        body: {
          title: note.title,
          content: note.content,
          pinned: !note.pinned,
          course_id: note.course_id,
        },
      })
      const updatedNote = result.note
      if (!updatedNote) throw new Error('The server did not return the updated note.')
      setNotes((current) => [
        updatedNote,
        ...current.filter((currentNote) => currentNote.id !== note.id),
      ].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updated_at - a.updated_at))
    } catch (requestError) {
      setNotesError(requestError instanceof Error ? requestError.message : 'Could not update note pin.')
    }
  }

  async function removeNote(note: Note) {
    setNotesError('')
    try {
      await notesRequest(`/${encodeURIComponent(note.id)}`, { method: 'DELETE' })
      setNotes((current) => current.filter((currentNote) => currentNote.id !== note.id))
    } catch (requestError) {
      setNotesError(requestError instanceof Error ? requestError.message : 'Could not remove the note.')
    }
  }

  async function submitTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setTaskSaving(true)
    setTasksError('')
    try {
      const result = await tasksRequest('', {
        method: 'POST',
        body: { text: taskDraft },
      })
      const newTask = result.task
      if (!newTask) throw new Error('The server did not return the saved task.')
      setTasks((current) => [newTask, ...current])
      setTaskDraft('')
    } catch (requestError) {
      setTasksError(requestError instanceof Error ? requestError.message : 'Could not add task.')
    } finally {
      setTaskSaving(false)
    }
  }

  async function toggleTask(task: Task) {
    setTasksError('')
    try {
      const result = await tasksRequest(`/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        body: { completed: !task.completed },
      })
      const updatedTask = result.task
      if (!updatedTask) throw new Error('The server did not return the updated task.')
      setTasks((current) =>
        current
          .map((currentTask) => currentTask.id === task.id ? updatedTask : currentTask)
          .sort((a, b) => Number(a.completed) - Number(b.completed) || b.created_at - a.created_at),
      )
    } catch (requestError) {
      setTasksError(requestError instanceof Error ? requestError.message : 'Could not update task.')
    }
  }

  async function removeTask(task: Task) {
    setTasksError('')
    try {
      await tasksRequest(`/${encodeURIComponent(task.id)}`, { method: 'DELETE' })
      setTasks((current) => current.filter((currentTask) => currentTask.id !== task.id))
    } catch (requestError) {
      setTasksError(requestError instanceof Error ? requestError.message : 'Could not remove task.')
    }
  }

  function navigateTo(page: WorkspacePage) {
    const path = page === 'dashboard'
      ? '/'
      : page === 'courses' ? '/courses'
      : page === 'notes' ? '/notes'
        : page === 'calendar' ? '/calendar'
          : page === 'hours' ? '/hours'
          : page === 'goals' ? '/hours/goals'
          : page === 'grades' ? '/grades' : '/notifications'
    if (window.location.pathname !== path) {
      window.history.pushState(null, '', path)
    }
    setSelectedCourseId(null)
    activePageRef.current = page
    setActivePage(page)
    setNotificationDropdownOpen(false)
  }

  function openCalendarEditor(event?: CalendarEvent, date = selectedCalendarDate) {
    setEditingCalendarEventId(event?.id ?? null)
    setCalendarDraft(event ? {
      title: event.title,
      description: event.description,
      color: event.color,
      event_type: event.event_type,
      schedule: event.schedule,
      event_date: event.event_date,
      start_date: event.start_date,
      end_date: event.end_date,
      weekdays: [...event.weekdays],
      start_time: event.start_time,
      end_time: event.end_time,
      reminder_days: event.reminder_days,
      course_id: event.course_id,
    } : makeCalendarDraft(date))
    if (!event) {
      setCalendarDraft((current) => ({ ...current, course_id: selectedCourseForItems }))
    }
    setCalendarEditorError('')
    setCalendarEditorOpen(true)
  }

  async function submitCalendarEvent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setCalendarSaving(true)
    setCalendarEditorError('')
    try {
      const result = await calendarEventsRequest(
        editingCalendarEventId ? `/${encodeURIComponent(editingCalendarEventId)}` : '',
        { method: editingCalendarEventId ? 'PUT' : 'POST', body: calendarDraft },
      )
      const savedEvent = result.event
      if (!savedEvent) throw new Error('The server did not return the saved calendar item.')
      setCalendarEvents((current) => [
        savedEvent,
        ...current.filter((currentEvent) => currentEvent.id !== savedEvent.id),
      ])
      setCalendarEditorOpen(false)
    } catch (requestError) {
      setCalendarEditorError(requestError instanceof Error ? requestError.message : 'Could not save calendar item.')
    } finally {
      setCalendarSaving(false)
    }
  }

  async function removeCalendarEvent(event: CalendarEvent) {
    setCalendarError('')
    try {
      await calendarEventsRequest(`/${encodeURIComponent(event.id)}`, { method: 'DELETE' })
      setCalendarEvents((current) => current.filter((currentEvent) => currentEvent.id !== event.id))
    } catch (requestError) {
      setCalendarError(requestError instanceof Error ? requestError.message : 'Could not delete calendar item.')
    }
  }

  function changeCalendarMonth(amount: number) {
    setCalendarMonth((current) => new Date(current.getFullYear(), current.getMonth() + amount, 1))
  }

  async function saveUniversityToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setUniversityTokenBusy(true)
    setUniversityTokenError('')
    setUniversityTokenMessage('')
    try {
      const status = await universityTokenRequest({
        method: 'PUT',
        token: universityToken.trim(),
      })
      setUniversityTokenStatus(status)
      setUniversityToken('')
      setUniversityTokenMessage('Token saved securely.')
    } catch (requestError) {
      setUniversityTokenError(
        requestError instanceof Error ? requestError.message : 'Could not save the university token.',
      )
    } finally {
      setUniversityTokenBusy(false)
    }
  }

  async function deleteUniversityToken() {
    setUniversityTokenBusy(true)
    setUniversityTokenError('')
    setUniversityTokenMessage('')
    try {
      const status = await universityTokenRequest({ method: 'DELETE' })
      setUniversityTokenStatus(status)
      setUniversityToken('')
      setUniversityTokenMessage('Saved token removed.')
    } catch (requestError) {
      setUniversityTokenError(
        requestError instanceof Error ? requestError.message : 'Could not remove the university token.',
      )
    } finally {
      setUniversityTokenBusy(false)
    }
  }

  const filteredShortcuts = shortcuts.filter((shortcut) =>
    `${shortcut.name} ${shortcut.url}`.toLowerCase().includes(search.toLowerCase()),
  )
  const selectedCourse = courses.find((course) => course.id === selectedCourseId) ?? null
  const viewingAllMaterials = selectedCourseId === 'all'
  const viewingUnassigned = selectedCourseId === 'unassigned'
  const selectedCourseForItems = viewingUnassigned ? null : selectedCourse?.id ?? null
  const visibleCourseId = viewingUnassigned ? null : selectedCourse?.id
  const courseNotes = viewingAllMaterials ? notes : notes.filter((note) => note.course_id === visibleCourseId)
  const courseShortcuts = viewingAllMaterials ? shortcuts : shortcuts.filter((shortcut) => shortcut.course_id === visibleCourseId)
  const courseCalendarEvents = viewingAllMaterials ? calendarEvents : calendarEvents.filter((event) => event.course_id === visibleCourseId)
  const courseGrades = viewingAllMaterials ? grades : grades.filter((grade) => grade.course_id === visibleCourseId)
  const unassignedCount = [
    grades.filter((item) => item.course_id === null).length,
    shortcuts.filter((item) => item.course_id === null).length,
    notes.filter((item) => item.course_id === null).length,
    calendarEvents.filter((item) => item.course_id === null).length,
  ].reduce((total, count) => total + count, 0)
  const calendarReminders = getCalendarReminders(calendarEvents, calendarToday)
  const calendarDates = getCalendarMonthDates(calendarMonth)
  const selectedDateEvents = calendarEvents.filter((event) => eventOccursOnDate(event, selectedCalendarDate))
  if (!authChecked) {
    return (
      <main className="auth-page" role="status">
        <p>Checking your session…</p>
      </main>
    )
  }

  if (!user) {
    return (
      <main className="auth-page">
        <section aria-labelledby="auth-title" className="auth-dialog">
          <div className="auth-brand-mark"><span /></div>
          <h1 id="auth-title">{mode === 'login' ? 'Welcome back' : 'Create your account'}</h1>
          <form className="auth-form" onSubmit={submitAuth}>
            {mode === 'register' && (
              <label>
                Username
                <input
                  autoComplete="username"
                  maxLength={32}
                  minLength={2}
                  onChange={(event) => setUsername(event.target.value)}
                  required
                  value={username}
                />
              </label>
            )}
            <label>
              Email
              <input
                autoComplete="email"
                onChange={(event) => setEmail(event.target.value)}
                required
                type="email"
                value={email}
              />
            </label>
            <label>
              Password
              <input
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                minLength={mode === 'register' ? 8 : undefined}
                onChange={(event) => setPassword(event.target.value)}
                required
                type="password"
                value={password}
              />
            </label>
            {error && <p className="auth-error" role="alert">{error}</p>}
            <button className="auth-submit" disabled={submitting} type="submit">
              {submitting ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}
            </button>
          </form>
          <p className="auth-switch">
            {mode === 'login' ? 'New here?' : 'Already have an account?'}{' '}
            <button
              onClick={() => {
                setMode(mode === 'login' ? 'register' : 'login')
                setError('')
              }}
              type="button"
            >
              {mode === 'login' ? 'Create an account' : 'Log in'}
            </button>
          </p>
        </section>
      </main>
    )
  }

  return (
    <div className="app-shell">
      <aside className="sidebar" aria-label="Main menu">
        <div className="sidebar-brand">
          <span className="sidebar-brand-mark"><Icon name="notes" size={18} /></span>
          <span>Studyspace</span>
        </div>
        <nav className="sidebar-nav" aria-label="Workspace">
          <button
            aria-current={activePage === 'dashboard' ? 'page' : undefined}
            className={`sidebar-nav-item ${activePage === 'dashboard' ? 'sidebar-nav-item-active' : ''}`}
            onClick={() => navigateTo('dashboard')}
            type="button"
          >
            <Icon name="home" size={17} />
            <span>Dashboard</span>
          </button>
          <button
            aria-label="Courses"
            aria-current={activePage === 'courses' ? 'page' : undefined}
            className={`sidebar-nav-item ${activePage === 'courses' ? 'sidebar-nav-item-active' : ''}`}
            onClick={() => navigateTo('courses')}
            type="button"
          >
            <Icon name="notes" size={17} />
            <span>Courses</span>
            {courses.length > 0 && <span className="sidebar-nav-count">{courses.length}</span>}
          </button>
          <button
            aria-current={activePage === 'notes' ? 'page' : undefined}
            className={`sidebar-nav-item ${activePage === 'notes' ? 'sidebar-nav-item-active' : ''}`}
            onClick={() => navigateTo('notes')}
            type="button"
          >
            <Icon name="notes" size={17} />
            <span>Notes</span>
            {notes.length > 0 && <span className="sidebar-nav-count">{notes.length}</span>}
          </button>
          <button
            aria-current={activePage === 'calendar' ? 'page' : undefined}
            className={`sidebar-nav-item ${activePage === 'calendar' ? 'sidebar-nav-item-active' : ''}`}
            onClick={() => navigateTo('calendar')}
            type="button"
          >
            <Icon name="calendar" size={17} />
            <span>Calendar</span>
          </button>
          <button
            aria-label="Hours"
            aria-current={activePage === 'hours' || activePage === 'goals' ? 'page' : undefined}
            className={`sidebar-nav-item ${activePage === 'hours' || activePage === 'goals' ? 'sidebar-nav-item-active' : ''}`}
            onClick={() => navigateTo('hours')}
            type="button"
          >
            <Icon name="clock" size={17} />
            <span>Hours</span>
          </button>
          <button
            aria-label="Grades"
            aria-current={activePage === 'grades' ? 'page' : undefined}
            className={`sidebar-nav-item ${activePage === 'grades' ? 'sidebar-nav-item-active' : ''}`}
            onClick={() => navigateTo('grades')}
            type="button"
          >
            <Icon name="grade" size={17} />
            <span>Grades</span>
          </button>
        </nav>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <div className="breadcrumb">
            <span>Workspace</span><Icon name="chevron" size={15} />
            <strong>
              {activePage === 'notes' ? 'Notes'
                : activePage === 'courses' ? (viewingAllMaterials ? 'All materials' : viewingUnassigned ? 'Unassigned materials' : selectedCourse?.name ?? 'Courses')
                : activePage === 'calendar' ? 'Calendar'
                  : activePage === 'hours' ? 'Hours'
                  : activePage === 'goals' ? 'Goals'
                  : activePage === 'grades' ? 'Grades'
                  : activePage === 'notifications' ? 'Notifications' : 'Overview'}
            </strong>
          </div>
          <div className="topbar-actions">
            {activePage === 'dashboard' && (
              <label className="search-box">
                <Icon name="search" size={17} />
                <input
                  type="search"
                  placeholder="Search your shortcuts..."
                  aria-label="Search your shortcuts"
                  onChange={(event) => setSearch(event.target.value)}
                  value={search}
                />
                <kbd>/</kbd>
              </label>
            )}
            <div className="notification-menu-wrap">
              <button
                aria-expanded={notificationDropdownOpen}
                aria-label={`Notifications${calendarReminders.length ? ` (${calendarReminders.length})` : ''}`}
                className="icon-button notification-button"
                onClick={() => setNotificationDropdownOpen((open) => !open)}
                type="button"
              >
                <Icon name="bell" size={19} />
                {calendarReminders.length > 0 && <span>{calendarReminders.length > 9 ? '9+' : calendarReminders.length}</span>}
              </button>
              {notificationDropdownOpen && (
                <div className="notification-dropdown">
                  <div className="notification-dropdown-heading">
                    <strong>Upcoming reminders</strong>
                    <span>{calendarReminders.length}</span>
                  </div>
                  {calendarReminders.length === 0 ? (
                    <p className="notification-empty">No upcoming reminders.</p>
                  ) : (
                    <ul>
                      {calendarReminders.slice(0, 5).map((reminder) => (
                        <li key={`${reminder.event.id}-${reminder.occurrenceDate}`}>
                          <span className="notification-color" style={{ backgroundColor: reminder.event.color }} />
                          <button
                            className="notification-item"
                            onClick={() => {
                              setSelectedCalendarDate(reminder.occurrenceDate)
                              setCalendarMonth(() => {
                                const date = parseLocalDate(reminder.occurrenceDate)
                                return new Date(date.getFullYear(), date.getMonth(), 1)
                              })
                              navigateTo('calendar')
                            }}
                            type="button"
                          >
                            <strong>{reminder.event.title}</strong>
                            <span>{formatReminderDate(reminder.reminderDate, calendarToday)} · {formatCalendarDate(reminder.occurrenceDate, { month: 'short', day: 'numeric' })}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <button className="notification-see-all" onClick={() => navigateTo('notifications')} type="button">
                    See all reminders
                  </button>
                </div>
              )}
            </div>
            <div className="account-actions">
              <div className="account-avatar" aria-label={`Signed in as ${user.username}`}>
                {user.username.slice(0, 1).toUpperCase()}
              </div>
              <span className="account-name">{user.username}</span>
              <button
                aria-label="University token settings"
                className="account-tool-button"
                onClick={() => setUniversityTokenOpen(true)}
                title="University token settings"
                type="button"
              >
                <Icon name="key" size={16} />
              </button>
              <button className="logout-button" onClick={logout} type="button">Log out</button>
            </div>
          </div>
        </header>
        {error && <p className="global-error" role="alert">{error}</p>}
        {courseError && <p className="global-error" role="alert">{courseError}</p>}
        {activePage === 'courses' ? (
          <section className="dashboard courses-page">
            {selectedCourseId && (selectedCourse || viewingUnassigned || viewingAllMaterials) ? (
              <>
                <div className="dashboard-heading">
                  <div
                    className="course-page-title"
                    style={selectedCourse ? { '--course-color': selectedCourse.color } as React.CSSProperties : undefined}
                  >
                    <h1>
                      {viewingAllMaterials
                        ? 'All materials'
                        : viewingUnassigned ? 'Unassigned materials' : selectedCourse?.name}
                    </h1>
                  </div>
                  <div className="course-page-actions">
                    {selectedCourse && (
                      <>
                        <button className="text-action" onClick={() => openCourseEditor(selectedCourse)} type="button">
                          <Icon name="edit" size={15} /> Edit course
                        </button>
                        <button className="text-action course-delete-action" onClick={() => confirmCourseDeletion(selectedCourse)} type="button">
                          <Icon name="trash" size={15} /> Delete
                        </button>
                      </>
                    )}
                    <button className="text-action" onClick={showCourseList} type="button">
                      All courses <Icon name="chevron" size={15} />
                    </button>
                  </div>
                </div>
                <section aria-label="Add study materials" className="course-add-materials">
                  <div className="course-add-materials-heading">
                    <h2>Add study material</h2>
                  </div>
                  <div className="course-add-material-actions">
                    <button className="course-add-material-button" onClick={() => openNoteEditor()} type="button">
                      <Icon name="notes" size={16} /> Add note
                    </button>
                    <button className="course-add-material-button" onClick={() => openShortcutEditor()} type="button">
                      <Icon name="globe" size={16} /> Add website
                    </button>
                    <button className="course-add-material-button" onClick={() => openCalendarEditor()} type="button">
                      <Icon name="calendar" size={16} /> Add calendar item
                    </button>
                    <button className="course-add-material-button" onClick={() => openGradeEditor()} type="button">
                      <Icon name="grade" size={16} /> Add grade
                    </button>
                  </div>
                </section>
                {coursesLoading ? (
                  <div className="shortcuts-message">Loading your course materials…</div>
                ) : (
                  <div className="course-material-sections">
                    <section className="course-material-section">
                      <h2>Notes <span>{courseNotes.length}</span></h2>
                      {courseNotes.length === 0 ? <p>No notes in this course.</p> : (
                        <div className="course-material-list">
                          {courseNotes.map((note) => (
                            <button className="course-material-item" key={note.id} onClick={() => openNoteEditor(note)} type="button">
                              <Icon name="notes" size={17} />
                              <span><strong>{note.title}</strong><small>{note.content.trim() || 'No note content'}</small></span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                    <section className="course-material-section">
                      <h2>Websites <span>{courseShortcuts.length}</span></h2>
                      {courseShortcuts.length === 0 ? <p>No websites in this course.</p> : (
                        <div className="course-material-list">
                          {courseShortcuts.map((shortcut) => (
                            <div className="course-material-item" key={shortcut.id}>
                              <Icon name="globe" size={17} />
                              <a href={shortcut.url} rel="noreferrer" target="_blank">
                                <strong>{shortcut.name}</strong><small>{new URL(shortcut.url).hostname}</small>
                              </a>
                              <button aria-label={`Edit ${shortcut.name}`} className="course-material-edit" onClick={() => openShortcutEditor(shortcut)} type="button">
                                <Icon name="edit" size={15} />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </section>
                    <section className="course-material-section">
                      <h2>Calendar <span>{courseCalendarEvents.length}</span></h2>
                      {courseCalendarEvents.length === 0 ? <p>No calendar items in this course.</p> : (
                        <div className="course-material-list">
                          {courseCalendarEvents.map((calendarEvent) => (
                            <button
                              className="course-material-item"
                              key={calendarEvent.id}
                              onClick={() => {
                                const date = calendarEvent.event_date ?? calendarEvent.start_date ?? calendarToday
                                setSelectedCalendarDate(date)
                                const parsed = parseLocalDate(date)
                                setCalendarMonth(new Date(parsed.getFullYear(), parsed.getMonth(), 1))
                                openCalendarEditor(calendarEvent, date)
                              }}
                              type="button"
                            >
                              <span className="course-event-color" style={{ backgroundColor: calendarEvent.color }} />
                              <span><strong>{calendarEvent.title}</strong><small>{calendarEvent.event_type === 'class' ? 'Weekly class' : calendarEvent.event_date}</small></span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                    <section className="course-material-section">
                      <h2>Grades <span>{courseGrades.length}</span></h2>
                      {gradesError ? <p role="alert">{gradesError}</p> : courseGrades.length === 0 ? <p>No grades in this course.</p> : (
                        <div className="course-material-list">
                          {courseGrades.map((grade) => (
                            <button className="course-material-item" key={grade.id} onClick={() => openGradeEditor(grade)} type="button">
                              <Icon name="grade" size={17} />
                              <span><strong>{gradeTitle(grade)}</strong><small>{gradeDetails(grade)}</small></span>
                              <strong className="course-grade-value">{grade.grade === null ? '–' : formatGrade(grade.grade)}</strong>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  </div>
                )}
              </>
            ) : (
              <>
                <div className="dashboard-heading">
                  <div>
                    <h1>Courses</h1>
                  </div>
                  <button className="add-shortcut-button" onClick={() => openCourseEditor()} type="button">
                    <Icon name="plus" size={17} /> Add course
                  </button>
                </div>
                <section aria-label="Add study materials" className="course-add-materials">
                  <div className="course-add-materials-heading">
                    <h2>Add study material</h2>
                  </div>
                  <div className="course-add-material-actions">
                    <button className="course-add-material-button" onClick={() => openNoteEditor()} type="button">
                      <Icon name="notes" size={16} /> Add note
                    </button>
                    <button className="course-add-material-button" onClick={() => openShortcutEditor()} type="button">
                      <Icon name="globe" size={16} /> Add website
                    </button>
                    <button className="course-add-material-button" onClick={() => openCalendarEditor()} type="button">
                      <Icon name="calendar" size={16} /> Add calendar item
                    </button>
                    <button className="course-add-material-button" onClick={() => openGradeEditor()} type="button">
                      <Icon name="grade" size={16} /> Add grade
                    </button>
                  </div>
                </section>
                {coursesLoading ? (
                  <div className="shortcuts-message">Loading your courses…</div>
                ) : (
                  <div className="course-grid">
                    <button className="course-card unassigned-course-card" onClick={openAllMaterials} type="button">
                      <span className="course-card-color" />
                      <strong>All materials</strong>
                      <small>{shortcuts.length + notes.length + calendarEvents.length + grades.length} items</small>
                    </button>
                    {courses.map((course) => {
                      const count = [
                        grades.filter((item) => item.course_id === course.id).length,
                        shortcuts.filter((item) => item.course_id === course.id).length,
                        notes.filter((item) => item.course_id === course.id).length,
                        calendarEvents.filter((item) => item.course_id === course.id).length,
                      ].reduce((total, amount) => total + amount, 0)
                      return (
                        <article className="course-card" key={course.id}>
                          <button className="course-card-open" onClick={() => openCourse(course)} type="button">
                            <span className="course-card-color" style={{ backgroundColor: course.color }} />
                            <strong>{course.name}</strong>
                            <small>{count} {count === 1 ? 'item' : 'items'}</small>
                          </button>
                          <button aria-label={`Edit ${course.name}`} className="course-card-action" onClick={() => openCourseEditor(course)} type="button">
                            <Icon name="edit" size={15} />
                          </button>
                          <button aria-label={`Delete ${course.name}`} className="course-card-action course-card-delete" onClick={() => confirmCourseDeletion(course)} type="button">
                            <Icon name="trash" size={15} />
                          </button>
                        </article>
                      )
                    })}
                    <button className="course-card unassigned-course-card" onClick={openUnassignedMaterials} type="button">
                      <span className="course-card-color" />
                      <strong>Unassigned</strong>
                      <small>{unassignedCount} {unassignedCount === 1 ? 'item' : 'items'}</small>
                    </button>
                    {courses.length === 0 && unassignedCount === 0 && (
                      <p className="course-list-empty">No courses yet.</p>
                    )}
                  </div>
                )}
              </>
            )}
          </section>
        ) : activePage === 'dashboard' ? (
          <section className="dashboard">
            <div className="dashboard-heading">
              <div>
                <h1>Your shortcuts</h1>
              </div>
              <button
                className="add-shortcut-button"
                onClick={() => {
                  setShortcutError('')
                  openShortcutEditor()
                }}
                type="button"
              >
                <Icon name="plus" size={17} /> Add shortcut
              </button>
            </div>
            {dashboardError && <p className="global-error" role="alert">{dashboardError}</p>}
            {shortcutsLoading ? (
              <div className="shortcuts-message">Loading your shortcuts…</div>
            ) : shortcuts.length === 0 ? (
              <div className="empty-shortcuts">
                <span className="empty-shortcuts-icon"><Icon name="external" size={22} /></span>
                <h2>No shortcuts yet</h2>
                <button className="add-shortcut-button" onClick={() => openShortcutEditor()} type="button">
                  <Icon name="plus" size={17} /> Add your first shortcut
                </button>
              </div>
            ) : filteredShortcuts.length === 0 ? (
              <div className="shortcuts-message">No shortcuts match “{search}”.</div>
            ) : (
              <div className="shortcut-grid">
                {filteredShortcuts.map((shortcut) => (
                  <article className="shortcut-card" key={shortcut.id}>
                    <a className="shortcut-link" href={shortcut.url} rel="noreferrer" target="_blank">
                      <span className="shortcut-icon">
                        <Icon name="globe" size={23} />
                        {shortcut.icon_data && <img alt="" src={shortcut.icon_data} />}
                      </span>
                      <span className="shortcut-copy">
                        <strong>{shortcut.name}</strong>
                        <span>{new URL(shortcut.url).hostname}</span>
                      </span>
                      <Icon name="external" size={16} />
                    </a>
                    <button
                      aria-label={`Edit ${shortcut.name}`}
                      className="edit-shortcut-button"
                      onClick={() => openShortcutEditor(shortcut)}
                      title="Edit shortcut"
                      type="button"
                    >
                      <Icon name="edit" size={15} />
                    </button>
                    <button
                      aria-label={`Remove ${shortcut.name}`}
                      className="remove-shortcut-button"
                      onClick={() => void removeShortcut(shortcut.id)}
                      title="Remove shortcut"
                      type="button"
                    >
                      <Icon name="trash" size={15} />
                    </button>
                  </article>
                ))}
              </div>
            )}
            {tasksError && <p className="global-error" role="alert">{tasksError}</p>}
            <section className="task-list-section" aria-labelledby="task-list-title">
              <div className="section-heading">
                <div>
                  <h2 id="task-list-title">To-do list</h2>
                </div>
                {!tasksLoading && tasks.length > 0 && (
                  <span className="task-progress">
                    {tasks.filter((task) => task.completed).length}/{tasks.length} done
                  </span>
                )}
              </div>
              <form className="task-add-form" onSubmit={submitTask}>
                <input
                  aria-label="New task"
                  maxLength={300}
                  onChange={(event) => setTaskDraft(event.target.value)}
                  placeholder="Add a task…"
                  required
                  value={taskDraft}
                />
                <button aria-label="Add task" className="task-add-button" disabled={taskSaving || !taskDraft.trim()} type="submit">
                  <Icon name="plus" size={17} />
                </button>
              </form>
              {tasksLoading ? (
                <div className="shortcuts-message">Loading your tasks…</div>
              ) : tasks.length === 0 ? (
                <p className="task-list-empty">No tasks yet.</p>
              ) : (
                <ul className="task-list">
                  {tasks.map((task) => (
                    <li className={`task-row ${task.completed ? 'task-row-completed' : ''}`} key={task.id}>
                      <label className="task-check-label">
                        <input
                          checked={task.completed}
                          onChange={() => void toggleTask(task)}
                          type="checkbox"
                        />
                        <span className="task-checkmark"><Icon name="check" size={13} /></span>
                        <span className="task-text">{task.text}</span>
                      </label>
                      <button
                        aria-label={`Remove task: ${task.text}`}
                        className="task-remove-button"
                        onClick={() => void removeTask(task)}
                        title="Remove task"
                        type="button"
                      >
                        <Icon name="trash" size={15} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {notesError && <p className="global-error" role="alert">{notesError}</p>}
            <section className="pinned-notes-section" aria-labelledby="pinned-notes-title">
              <div className="section-heading">
                <div>
                  <h2 id="pinned-notes-title">Pinned notes</h2>
                </div>
                <button className="text-action" onClick={() => navigateTo('notes')} type="button">
                  All notes <Icon name="chevron" size={15} />
                </button>
              </div>
              {notesLoading ? (
                <div className="shortcuts-message">Loading your notes…</div>
              ) : notes.filter((note) => note.pinned).length === 0 ? (
                <p className="pinned-notes-empty">No pinned notes.</p>
              ) : (
                <div className="notes-grid pinned-notes-grid">
                  {notes.filter((note) => note.pinned).map((note) => (
                    <article className="note-card pinned-note-card" key={note.id}>
                      <button
                        className="note-card-open"
                        onClick={() => {
                          navigateTo('notes')
                          openNoteEditor(note)
                        }}
                        type="button"
                      >
                        <strong>{note.title}</strong>
                        <span>{note.content.trim() || 'No note content'}</span>
                      </button>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </section>
        ) : activePage === 'grades' ? (
          <GradesPage
            courses={courses}
            error={gradesError}
            filters={gradeFilters}
            grades={grades}
            loading={gradesLoading || coursesLoading}
            onAddCourse={() => openCourseEditor()}
            onDelete={(grade) => setDeletion({
              title: `Delete ${gradeTitle(grade)}?`,
              onDelete: () => void removeGrade(grade),
            })}
            onAdd={(courseId) => openGradeEditor(undefined, courseId)}
            onEdit={openGradeEditor}
            onDeleteCourse={confirmCourseDeletion}
            onEditCourse={openCourseEditor}
            onFiltersChange={setGradeFilters}
          />
        ) : activePage === 'hours' || activePage === 'goals' ? (
          <HoursPage courses={courses} onEditCourse={openCourseEditor} onNavigate={navigateTo} page={activePage} />
        ) : activePage === 'notes' ? (
          <section className="dashboard notes-page">
            <div className="dashboard-heading">
              <div>
                <h1>Notes</h1>
              </div>
              <button className="add-shortcut-button" onClick={() => openNoteEditor()} type="button">
                <Icon name="plus" size={17} /> New note
              </button>
            </div>
            {notesError && <p className="global-error" role="alert">{notesError}</p>}
            {notesLoading ? (
              <div className="shortcuts-message">Loading your notes…</div>
            ) : notes.length === 0 ? (
              <div className="empty-shortcuts">
                <span className="empty-shortcuts-icon"><Icon name="notes" size={22} /></span>
                <h2>No notes yet</h2>
                <button className="add-shortcut-button" onClick={() => openNoteEditor()} type="button">
                  <Icon name="plus" size={17} /> Create your first note
                </button>
              </div>
            ) : (
              <div className="notes-grid">
                {notes.map((note) => (
                  <article className="note-card" key={note.id}>
                    <div className="note-card-heading">
                      <button className="note-card-open" onClick={() => openNoteEditor(note)} type="button">
                        <strong>{note.title}</strong>
                        <span>{note.content.trim() || 'No note content'}</span>
                      </button>
                      <button
                        aria-label={note.pinned ? `Unpin ${note.title}` : `Pin ${note.title}`}
                        aria-pressed={note.pinned}
                        className={`note-icon-button ${note.pinned ? 'note-icon-button-pinned' : ''}`}
                        onClick={() => void toggleNotePin(note)}
                        title={note.pinned ? 'Unpin note from dashboard' : 'Pin note to dashboard'}
                        type="button"
                      >
                        <Icon name="pin" size={16} />
                      </button>
                    </div>
                    <div className="note-card-footer">
                      <span>{new Date(note.updated_at * 1000).toLocaleDateString()}</span>
                      <button className="note-delete-button" onClick={() => void removeNote(note)} type="button">
                        <Icon name="trash" size={14} /> Delete
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        ) : activePage === 'calendar' ? (
          <section className="dashboard calendar-page">
            <div className="dashboard-heading">
              <div>
                <h1>Calendar</h1>
              </div>
              <button className="add-shortcut-button" onClick={() => openCalendarEditor()} type="button">
                <Icon name="plus" size={17} /> Add event or class
              </button>
            </div>
            {calendarError && <p className="global-error" role="alert">{calendarError}</p>}
            {calendarLoading ? (
              <div className="shortcuts-message">Loading your calendar…</div>
            ) : (
              <>
                <section className="calendar-month" aria-label="Monthly calendar">
                  <div className="calendar-month-heading">
                    <div>
                      <h2>{calendarMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
                    </div>
                    <div className="calendar-month-actions">
                      <button className="calendar-nav-button" aria-label="Previous month" onClick={() => changeCalendarMonth(-1)} type="button">‹</button>
                      <button
                        className="calendar-today-button"
                        onClick={() => {
                          const today = localDateString(new Date())
                          setSelectedCalendarDate(today)
                          setCalendarMonth(new Date(new Date().getFullYear(), new Date().getMonth(), 1))
                        }}
                        type="button"
                      >
                        Today
                      </button>
                      <button className="calendar-nav-button" aria-label="Next month" onClick={() => changeCalendarMonth(1)} type="button">›</button>
                    </div>
                  </div>
                  <div className="calendar-weekdays" aria-hidden="true">
                    {WEEKDAYS.map((day) => <span key={day.value}>{day.short}</span>)}
                  </div>
                  <div className="calendar-month-grid">
                    {calendarDates.map((date) => {
                      const dayEvents = calendarEvents.filter((event) => eventOccursOnDate(event, date))
                      const inMonth = parseLocalDate(date).getMonth() === calendarMonth.getMonth()
                      return (
                        <div
                          className={`calendar-day-cell ${inMonth ? '' : 'calendar-day-outside'} ${date === selectedCalendarDate ? 'calendar-day-selected' : ''} ${date === calendarToday ? 'calendar-day-today' : ''}`}
                          key={date}
                        >
                          <button
                            aria-label={formatCalendarDate(date)}
                            aria-pressed={date === selectedCalendarDate}
                            className="calendar-day-number"
                            onClick={() => setSelectedCalendarDate(date)}
                            type="button"
                          >
                            {parseLocalDate(date).getDate()}
                          </button>
                          <div className="calendar-day-items">
                            {dayEvents.slice(0, 3).map((calendarEvent) => (
                              <button
                                className="calendar-day-event"
                                key={calendarEvent.id}
                                onClick={() => {
                                  setSelectedCalendarDate(date)
                                  openCalendarEditor(calendarEvent, date)
                                }}
                                style={{ '--event-color': calendarEvent.color } as React.CSSProperties}
                                title={calendarEvent.title}
                                type="button"
                              >
                                <span />
                                {calendarEvent.title}
                              </button>
                            ))}
                            {dayEvents.length > 3 && <span className="calendar-day-more">+{dayEvents.length - 3} more</span>}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>

                <section className="calendar-selected-day" aria-labelledby="selected-day-heading">
                  <div className="section-heading">
                    <div>
                      <h2 id="selected-day-heading">{formatCalendarDate(selectedCalendarDate, { weekday: 'long', month: 'long', day: 'numeric' })}</h2>
                    </div>
                    <button className="text-action" onClick={() => openCalendarEditor(undefined, selectedCalendarDate)} type="button">
                      <Icon name="plus" size={15} /> Add to this day
                    </button>
                  </div>
                  {selectedDateEvents.length === 0 ? (
                    <p className="calendar-no-events">Nothing scheduled for this day.</p>
                  ) : (
                    <div className="calendar-event-list">
                      {selectedDateEvents.map((calendarEvent) => (
                        <article className="calendar-event-row" key={calendarEvent.id}>
                          <span className="calendar-event-accent" style={{ backgroundColor: calendarEvent.color }} />
                          <div className="calendar-event-content">
                            <div className="calendar-event-title-line">
                              <span className="calendar-event-kind">{calendarEvent.event_type === 'class' ? 'Weekly class' : 'Event'}</span>
                              <strong>{calendarEvent.title}</strong>
                            </div>
                            {(calendarEvent.start_time || calendarEvent.description) && (
                              <p className="calendar-event-meta">
                                {calendarEvent.start_time && (
                                  <span><Icon name="clock" size={13} /> {calendarEvent.start_time}–{calendarEvent.end_time}</span>
                                )}
                                {calendarEvent.description && <span>{calendarEvent.description}</span>}
                              </p>
                            )}
                          </div>
                          {calendarEvent.reminder_days > 0 && (
                            <span className="calendar-reminder-tag">{calendarEvent.reminder_days}d reminder</span>
                          )}
                          <button aria-label={`Edit ${calendarEvent.title}`} className="calendar-item-button" onClick={() => openCalendarEditor(calendarEvent, selectedCalendarDate)} type="button">
                            <Icon name="edit" size={15} />
                          </button>
                          <button aria-label={`Delete ${calendarEvent.title}`} className="calendar-item-button calendar-item-delete" onClick={() => void removeCalendarEvent(calendarEvent)} type="button">
                            <Icon name="trash" size={15} />
                          </button>
                        </article>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </section>
        ) : (
          <section className="dashboard notifications-page">
            <div className="dashboard-heading">
              <div>
                <h1>Notifications</h1>
              </div>
              <button className="text-action" onClick={() => navigateTo('calendar')} type="button">
                Open calendar <Icon name="chevron" size={15} />
              </button>
            </div>
            {calendarError && <p className="global-error" role="alert">{calendarError}</p>}
            {calendarLoading ? (
              <div className="shortcuts-message">Loading reminders…</div>
            ) : calendarReminders.length === 0 ? (
              <div className="empty-shortcuts">
                <span className="empty-shortcuts-icon"><Icon name="bell" size={22} /></span>
                <h2>No upcoming reminders</h2>
                <button className="add-shortcut-button" onClick={() => navigateTo('calendar')} type="button">
                  <Icon name="calendar" size={16} /> Go to calendar
                </button>
              </div>
            ) : (
              <div className="notification-list">
                {calendarReminders.map((reminder) => (
                  <button
                    className="notification-card"
                    key={`${reminder.event.id}-${reminder.occurrenceDate}`}
                    onClick={() => {
                      setSelectedCalendarDate(reminder.occurrenceDate)
                      const date = parseLocalDate(reminder.occurrenceDate)
                      setCalendarMonth(new Date(date.getFullYear(), date.getMonth(), 1))
                      navigateTo('calendar')
                    }}
                    type="button"
                  >
                    <span className="notification-card-color" style={{ backgroundColor: reminder.event.color }} />
                    <span className="notification-card-copy">
                      <strong>{reminder.event.title}</strong>
                      <span>{reminder.event.event_type === 'class' ? 'Weekly class' : 'Event'} · {reminder.event.description || 'No description'}</span>
                    </span>
                    <span className="notification-card-dates">
                      <strong>{formatReminderDate(reminder.reminderDate, calendarToday)}</strong>
                      <span>For {formatCalendarDate(reminder.occurrenceDate, { weekday: 'short', month: 'short', day: 'numeric' })}</span>
                    </span>
                    <Icon name="chevron" size={16} />
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </main>

      {calendarEditorOpen && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setCalendarEditorOpen(false)
          }}
        >
          <section aria-labelledby="calendar-editor-title" aria-modal="true" className="auth-dialog calendar-editor-dialog" role="dialog">
            <button aria-label="Close" className="auth-close" onClick={() => setCalendarEditorOpen(false)} type="button">×</button>
            <span className="university-icon"><Icon name="calendar" size={19} /></span>
            <h1 id="calendar-editor-title">{editingCalendarEventId ? 'Edit calendar item' : 'Add to calendar'}</h1>
            <form className="auth-form calendar-editor-form" onSubmit={submitCalendarEvent}>
              <label>
                Type
                <select
                  onChange={(event) => {
                    const eventType = event.target.value as CalendarEvent['event_type']
                    setCalendarDraft((current) => eventType === 'class'
                      ? {
                        ...current,
                        event_type: 'class',
                        schedule: 'weekly',
                        event_date: null,
                        start_date: selectedCalendarDate,
                        end_date: shiftDate(selectedCalendarDate, 90),
                        weekdays: [parseLocalDate(selectedCalendarDate).getDay() || 7],
                      }
                      : {
                        ...current,
                        event_type: 'event',
                        schedule: 'once',
                        event_date: selectedCalendarDate,
                        start_date: null,
                        end_date: null,
                        weekdays: [],
                      })
                  }}
                  value={calendarDraft.event_type}
                >
                  <option value="event">One-day event (test, deadline, etc.)</option>
                  <option value="class">Weekly class</option>
                </select>
              </label>
              <label>
                Title
                <input
                  autoFocus
                  maxLength={120}
                  onChange={(event) => setCalendarDraft((current) => ({ ...current, title: event.target.value }))}
                  required
                  value={calendarDraft.title}
                />
              </label>
              <label>
                Description
                <textarea
                  maxLength={4000}
                  onChange={(event) => setCalendarDraft((current) => ({ ...current, description: event.target.value }))}
                  placeholder="Add useful details…"
                  value={calendarDraft.description}
                />
              </label>
              <CourseSelect
                courses={courses}
                onChange={(courseId) => setCalendarDraft((current) => ({ ...current, course_id: courseId || null }))}
                value={calendarDraft.course_id ?? ''}
              />
              {calendarDraft.event_type === 'event' ? (
                <label>
                  Date
                  <input
                    onChange={(event) => {
                      setSelectedCalendarDate(event.target.value)
                      const date = parseLocalDate(event.target.value)
                      setCalendarMonth(new Date(date.getFullYear(), date.getMonth(), 1))
                      setCalendarDraft((current) => ({ ...current, event_date: event.target.value }))
                    }}
                    required
                    type="date"
                    value={calendarDraft.event_date ?? ''}
                  />
                </label>
              ) : (
                <>
                  <div className="calendar-date-range">
                    <label>
                      Starts
                      <input
                        onChange={(event) => setCalendarDraft((current) => ({ ...current, start_date: event.target.value }))}
                        required
                        type="date"
                        value={calendarDraft.start_date ?? ''}
                      />
                    </label>
                    <label>
                      Ends
                      <input
                        onChange={(event) => setCalendarDraft((current) => ({ ...current, end_date: event.target.value }))}
                        required
                        type="date"
                        value={calendarDraft.end_date ?? ''}
                      />
                    </label>
                  </div>
                  <fieldset className="calendar-weekday-picker">
                    <legend>Repeats on</legend>
                    <div>
                      {WEEKDAYS.map((day) => (
                        <label key={day.value} title={day.label}>
                          <input
                            checked={calendarDraft.weekdays.includes(day.value)}
                            onChange={(event) => setCalendarDraft((current) => ({
                              ...current,
                              weekdays: event.target.checked
                                ? [...current.weekdays, day.value].sort((a, b) => a - b)
                                : current.weekdays.filter((weekday) => weekday !== day.value),
                            }))}
                            type="checkbox"
                          />
                          <span>{day.short}</span>
                        </label>
                      ))}
                    </div>
                  </fieldset>
                </>
              )}
              <div className="calendar-date-range">
                <label>
                  Starts at
                  <input
                    onChange={(event) => setCalendarDraft((current) => ({ ...current, start_time: event.target.value || null }))}
                    type="time"
                    value={calendarDraft.start_time ?? ''}
                  />
                </label>
                <label>
                  Ends at
                  <input
                    onChange={(event) => setCalendarDraft((current) => ({ ...current, end_time: event.target.value || null }))}
                    type="time"
                    value={calendarDraft.end_time ?? ''}
                  />
                </label>
              </div>
              <label>
                Remind me
                <select
                  onChange={(event) => setCalendarDraft((current) => ({ ...current, reminder_days: Number(event.target.value) }))}
                  value={calendarDraft.reminder_days}
                >
                  <option value={0}>No reminder</option>
                  {Array.from({ length: 30 }, (_, index) => index + 1).map((days) => (
                    <option key={days} value={days}>{days} {days === 1 ? 'day' : 'days'} before</option>
                  ))}
                </select>
              </label>
              <ColorPicker
                onChange={(color) => setCalendarDraft((current) => ({ ...current, color }))}
                value={calendarDraft.color}
              />
              {calendarEditorError && <p className="auth-error" role="alert">{calendarEditorError}</p>}
              <button className="auth-submit" disabled={calendarSaving} type="submit">
                {calendarSaving ? 'Saving…' : editingCalendarEventId ? 'Save changes' : 'Add to calendar'}
              </button>
            </form>
          </section>
        </div>
      )}

      {noteEditorOpen && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setNoteEditorOpen(false)
          }}
        >
          <section aria-labelledby="note-editor-title" aria-modal="true" className="auth-dialog note-editor-dialog" role="dialog">
            <button aria-label="Close" className="auth-close" onClick={() => setNoteEditorOpen(false)} type="button">×</button>
            <span className="university-icon"><Icon name="notes" size={19} /></span>
            <h1 id="note-editor-title">{editingNoteId ? 'Edit note' : 'New note'}</h1>
            <form className="auth-form note-editor-form" onSubmit={submitNote}>
              <label>
                Title
                <input
                  autoFocus
                  maxLength={120}
                  onChange={(event) => setNoteTitle(event.target.value)}
                  required
                  value={noteTitle}
                />
              </label>
              <label>
                Note
                <textarea
                  maxLength={50000}
                  onChange={(event) => setNoteContent(event.target.value)}
                  placeholder="Write your study notes…"
                  value={noteContent}
                />
              </label>
              <label className="note-pin-option">
                <input checked={notePinned} onChange={(event) => setNotePinned(event.target.checked)} type="checkbox" />
                Pin this note to the dashboard
              </label>
              <CourseSelect courses={courses} onChange={setNoteCourseId} value={noteCourseId} />
              {noteEditorError && <p className="auth-error" role="alert">{noteEditorError}</p>}
              <button className="auth-submit" disabled={noteSaving} type="submit">
                {noteSaving ? 'Saving…' : editingNoteId ? 'Save changes' : 'Create note'}
              </button>
            </form>
          </section>
        </div>
      )}

      {courseEditorOpen && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setCourseEditorOpen(false)
          }}
        >
          <section aria-labelledby="course-editor-title" aria-modal="true" className="auth-dialog" role="dialog">
            <button aria-label="Close" className="auth-close" onClick={() => setCourseEditorOpen(false)} type="button">×</button>
            <span className="university-icon"><Icon name="notes" size={19} /></span>
            <h1 id="course-editor-title">{editingCourseId ? 'Edit course' : 'Add a course'}</h1>
            <form className="auth-form" onSubmit={submitCourse}>
              <label>
                <span className="required-label">Course name <Icon name="required" size={11} /></span>
                <input
                  autoFocus
                  maxLength={64}
                  onChange={(event) => setCourseNameDraft(event.target.value)}
                  required
                  value={courseNameDraft}
                />
              </label>
              <ColorPicker onChange={setCourseColorDraft} value={courseColorDraft} />
              {courseError && <p className="auth-error" role="alert">{courseError}</p>}
              <button className="auth-submit" disabled={courseSaving} type="submit">
                {courseSaving ? 'Saving…' : editingCourseId ? 'Save changes' : 'Create course'}
              </button>
            </form>
          </section>
        </div>
      )}

      {universityTokenOpen && user && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setUniversityTokenOpen(false)
          }}
        >
          <section aria-labelledby="university-token-title" aria-modal="true" className="auth-dialog university-token-dialog" role="dialog">
            <button
              aria-label="Close"
              className="auth-close"
              onClick={() => setUniversityTokenOpen(false)}
              type="button"
            >
              ×
            </button>
            <span className="university-icon"><Icon name="key" size={19} /></span>
            <h1 id="university-token-title">University website token</h1>
            <span className={`token-status ${universityTokenStatus.saved ? 'token-status-saved' : ''}`}>
              <span />
              {universityTokenStatus.saved ? 'Token saved' : universityTokenStatus.enabled ? 'Not connected' : 'Setup needed'}
            </span>
            {universityTokenStatus.enabled ? (
              <form className="university-token-form" onSubmit={saveUniversityToken}>
                <label htmlFor="university-jwt">University token</label>
                <textarea
                  autoComplete="off"
                  id="university-jwt"
                  maxLength={16384}
                  onChange={(event) => setUniversityToken(event.target.value)}
                  placeholder={universityTokenStatus.saved ? 'Paste a new token to replace the saved one' : 'Paste university token here'}
                  required
                  spellCheck={false}
                  value={universityToken}
                />
                <div className="university-token-actions">
                  <div>
                    {universityTokenStatus.saved && (
                      <button
                        className="remove-token-button"
                        disabled={universityTokenBusy}
                        onClick={() => void deleteUniversityToken()}
                        type="button"
                      >
                        Remove token
                      </button>
                    )}
                    <button
                      className="add-shortcut-button"
                      disabled={universityTokenBusy || !universityToken.trim()}
                      type="submit"
                    >
                      {universityTokenBusy ? 'Saving…' : universityTokenStatus.saved ? 'Replace token' : 'Save token'}
                    </button>
                  </div>
                </div>
                {universityTokenMessage && <p className="token-message" role="status">{universityTokenMessage}</p>}
                {universityTokenError && <p className="auth-error" role="alert">{universityTokenError}</p>}
              </form>
            ) : universityTokenStatus.saved ? (
              <div className="token-setup-note">
                <p>The saved token is encrypted, but the backend encryption key is unavailable. Configure the original JWT_ENCRYPTION_KEY to use it again.</p>
                {universityTokenError && <p className="auth-error" role="alert">{universityTokenError}</p>}
                <div className="token-disabled-actions">
                  {universityTokenMessage && <p className="token-message" role="status">{universityTokenMessage}</p>}
                  <button
                    className="remove-token-button"
                    disabled={universityTokenBusy}
                    onClick={() => void deleteUniversityToken()}
                    type="button"
                  >
                    Remove saved token
                  </button>
                </div>
              </div>
            ) : (
              <p className="token-setup-note">
                {universityTokenError || 'Token storage is disabled. Add JWT_ENCRYPTION_KEY to the project root .env file and restart the backend. See the README for setup.'}
              </p>
            )}
          </section>
        </div>
      )}

      {shortcutOpen && (
        <div
          className="auth-overlay"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setShortcutOpen(false)
              setEditingShortcutId(null)
            }
          }}
        >
          <section aria-labelledby="shortcut-title" aria-modal="true" className="auth-dialog" role="dialog">
            <button
              aria-label="Close"
              className="auth-close"
              onClick={() => {
                setShortcutOpen(false)
                setEditingShortcutId(null)
              }}
              type="button"
            >
              ×
            </button>
            <div className="auth-brand-mark"><span /></div>
            <h1 id="shortcut-title">{editingShortcutId ? 'Edit shortcut' : 'Add a shortcut'}</h1>
            <form className="auth-form" onSubmit={submitShortcut}>
              <label>
                Name
                <input
                  autoFocus
                  maxLength={64}
                  onChange={(event) => setShortcutName(event.target.value)}
                  placeholder="e.g. Course portal"
                  required
                  value={shortcutName}
                />
              </label>
              <label>
                Website URL
                <input
                  autoComplete="url"
                  onChange={(event) => setShortcutUrl(event.target.value)}
                  placeholder="example.com"
                  required
                  type="text"
                  value={shortcutUrl}
                />
              </label>
              <CourseSelect courses={courses} onChange={setShortcutCourseId} value={shortcutCourseId} />
              {shortcutError && <p className="auth-error" role="alert">{shortcutError}</p>}
              <button className="auth-submit" disabled={shortcutSubmitting} type="submit">
                {shortcutSubmitting
                  ? 'Saving shortcut…'
                  : editingShortcutId ? 'Save changes' : 'Save shortcut'}
              </button>
            </form>
          </section>
        </div>
      )}
      {gradeEditor && (
        <GradeEditor
          courses={courses}
          initial={gradeEditor}
          onAddCourse={createCourse}
          onClose={() => setGradeEditor(null)}
          onSaved={saveGrade}
        />
      )}
      {deletion && <DeleteDialog deletion={deletion} onClose={() => setDeletion(null)} />}
    </div>
  )
}

export default App
