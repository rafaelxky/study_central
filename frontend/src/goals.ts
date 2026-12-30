import { localDateString, parseLocalDate, shiftDate } from './dates.ts'

export type GoalPeriod = 'total' | 'daily' | 'weekly' | 'monthly'

// One version of a goal, valid from from_date until the next version starts.
export type GoalVersion = {
  from_date: string
  topic_id: string | null
  period: GoalPeriod
  minutes: number
  // Empty when the goal goes by its topic.
  name: string
  // Last day the version was active; null while it still is.
  closed_on: string | null
}

// Versions are ordered by from_date; the last one is current.
export type Goal = {
  id: string
  versions: GoalVersion[]
}

export type GoalEntry = {
  started_at: number
  ended_at: number | null
  topic_id: string | null
}

export type GoalProgress = {
  seconds: number
  targetSeconds: number
  completed: boolean
  // Day a total goal was reached.
  completedOn: string | null
  // Days left in the period, today included; null for total goals.
  daysLeft: number | null
}

export type GoalResult = {
  start: string
  // Last day of the period.
  end: string
  period: GoalPeriod
  seconds: number
  targetSeconds: number
  completed: boolean
}

export function currentVersion(goal: Goal): GoalVersion {
  return goal.versions[goal.versions.length - 1]
}

function periodStart(period: GoalPeriod, day: string): string {
  if (period === 'weekly') return shiftDate(day, -((parseLocalDate(day).getDay() + 6) % 7))
  if (period === 'monthly') return `${day.slice(0, 8)}01`
  return day
}

function nextPeriodStart(period: GoalPeriod, start: string): string {
  if (period === 'weekly') return shiftDate(start, 7)
  if (period === 'monthly') {
    const date = parseLocalDate(start)
    return localDateString(new Date(date.getFullYear(), date.getMonth() + 1, 1))
  }
  return shiftDate(start, 1)
}

// Finished entries count on the day they started, as in the Hours totals, until the goal is closed.
function finishedEntries(entries: GoalEntry[], { topic_id: topicId, closed_on: closedOn }: GoalVersion) {
  return entries
    .flatMap((entry) =>
      entry.ended_at === null || (topicId !== null && entry.topic_id !== topicId)
        ? []
        : [{ day: localDateString(new Date(entry.started_at * 1000)), seconds: entry.ended_at - entry.started_at }],
    )
    .filter((entry) => closedOn === null || entry.day <= closedOn)
}

function secondsByPeriod(version: GoalVersion, entries: GoalEntry[]): Map<string, number> {
  const totals = new Map<string, number>()
  for (const { day, seconds } of finishedEntries(entries, version)) {
    const start = periodStart(version.period, day)
    totals.set(start, (totals.get(start) ?? 0) + seconds)
  }
  return totals
}

export function goalProgress(goal: Goal, entries: GoalEntry[], today: string): GoalProgress {
  const version = currentVersion(goal)
  const targetSeconds = version.minutes * 60
  if (version.period === 'total') {
    let seconds = 0
    let completedOn: string | null = null
    const finished = finishedEntries(entries, version).sort((a, b) => a.day.localeCompare(b.day))
    for (const entry of finished) {
      seconds += entry.seconds
      if (completedOn === null && seconds >= targetSeconds) completedOn = entry.day
    }
    return { seconds, targetSeconds, completed: completedOn !== null, completedOn, daysLeft: null }
  }

  // A closed goal shows the period it was closed in.
  const lastDay = version.closed_on ?? today
  const start = periodStart(version.period, lastDay)
  const seconds = secondsByPeriod(version, entries).get(start) ?? 0
  const end = nextPeriodStart(version.period, start)
  let daysLeft = 0
  for (let day = lastDay; day < end; day = shiftDate(day, 1)) daysLeft += 1
  return { seconds, targetSeconds, completed: seconds >= targetSeconds, completedOn: null, daysLeft }
}

// Results of every period that has ended, newest first.
export function goalHistory(goal: Goal, entries: GoalEntry[], today: string): GoalResult[] {
  const results: GoalResult[] = []
  goal.versions.forEach((version, index) => {
    if (version.period === 'total') return
    const totals = secondsByPeriod(version, entries)
    const targetSeconds = version.minutes * 60
    const limit = [today, goal.versions[index + 1]?.from_date, version.closed_on]
      .reduce<string>((earliest, day) => day && day < earliest ? day : earliest, today)
    const addResult = (start: string, next: string) => {
      const seconds = totals.get(start) ?? 0
      results.push({
        start,
        end: shiftDate(next, -1),
        period: version.period,
        seconds,
        targetSeconds,
        completed: seconds >= targetSeconds,
      })
    }
    let start = periodStart(version.period, version.from_date)
    let next = nextPeriodStart(version.period, start)
    while (next <= limit) {
      addResult(start, next)
      start = next
      next = nextPeriodStart(version.period, start)
    }
    // The period a goal is closed in only counts if it was already completed.
    if (version.closed_on !== null && (totals.get(start) ?? 0) >= targetSeconds) addResult(start, next)
  })
  return results.reverse()
}

// Reopening in the period a goal was closed in continues it. Later on it starts again from
// today, so the time it was closed is not recorded as missed.
export function continuesWhenReopened(goal: Goal, today: string): boolean {
  const { closed_on: closedOn, period } = currentVersion(goal)
  return closedOn === null || period === 'total' || periodStart(period, closedOn) === periodStart(period, today)
}

// An edit applies from the current period on, so results of past periods stay as they were.
export function editFromDate(goal: Goal, period: GoalPeriod, today: string): string {
  const version = currentVersion(goal)
  if (version.period !== period) return today
  if (period === 'total') return version.from_date
  const start = periodStart(period, today)
  return start > version.from_date ? start : version.from_date
}

// Reads a typed duration as minutes: "6" is hours, "90m" is minutes, "1.5" is a decimal,
// and any other separator splits hours from minutes ("6:30", "6-30", "6/30", "6.30", "6h30").
export function parseDuration(text: string): number | null {
  const value = text.trim().toLowerCase()
  const minutesOnly = /^(\d{1,7})\s*m(?:ins?|inutes?)?$/.exec(value)
  if (minutesOnly) return Number(minutesOnly[1])
  const decimal = /^(\d{0,6})[.,](\d)\s*(?:h(?:ours?|rs?)?)?$/.exec(value)
  if (decimal) return Number(decimal[1] || 0) * 60 + Number(decimal[2]) * 6
  const hoursOnly = /^(\d{1,6})\s*(?:h(?:ours?|rs?)?)?$/.exec(value)
  if (hoursOnly) return Number(hoursOnly[1]) * 60
  const both = /^(\d{0,6})\s*(?:h(?:ours?|rs?)?|[^\da-z\s])?\s*(\d{1,2})\s*(?:m(?:ins?|inutes?)?)?$/.exec(value)
  // Without hours only a colon makes sense (":45"); "-6" is not a duration.
  if (!both || (!both[1] && !value.startsWith(':'))) return null
  return Number(both[1] || 0) * 60 + Number(both[2])
}

export function formatDurationInput(minutes: number): string {
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`
}
