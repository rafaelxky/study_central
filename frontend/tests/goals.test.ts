import assert from 'node:assert/strict'
import { test } from 'node:test'
import { continuesWhenReopened, editFromDate, formatDurationInput, goalHistory, goalProgress, parseDuration, type Goal, type GoalPeriod } from '../src/goals.ts'

const entry = (start: string, minutes: number, topic_id: string | null = 'am') => {
  const started_at = new Date(start).getTime() / 1000
  return { started_at, ended_at: started_at + minutes * 60, topic_id }
}
const goal = (period: GoalPeriod, minutes: number, from_date: string, topic_id: string | null = 'am'): Goal =>
  ({ id: 'g', versions: [{ period, minutes, from_date, topic_id, name: '', closed_on: null }] })
const summary = (item: Goal, entries: ReturnType<typeof entry>[], today: string) =>
  goalHistory(item, entries, today).map((result) => [result.start, result.end, result.seconds / 60, result.completed])

test('total goals count everything and keep the day they were reached', () => {
  const entries = [entry('2026-12-20T10:00', 60), entry('2026-12-01T10:00', 60), entry('2026-12-22T10:00', 5, 'other')]
  const progress = goalProgress(goal('total', 120, '2026-12-30'), entries, '2026-12-30')
  assert.deepEqual([progress.seconds, progress.completedOn, progress.daysLeft], [7200, '2026-12-20', null])
  assert.deepEqual(summary(goal('total', 120, '2026-12-01'), entries, '2026-12-30'), [])
})

test('open entries are ignored and all-topic goals include entries without a topic', () => {
  const open = { ...entry('2026-12-30T10:00', 0), ended_at: null }
  const entries = [open, entry('2026-12-30T08:00', 30, null), entry('2026-12-30T09:00', 30)]
  assert.equal(goalProgress(goal('daily', 60, '2026-12-30', null), entries, '2026-12-30').seconds, 3600)
  assert.equal(goalProgress(goal('daily', 60, '2026-12-30'), entries, '2026-12-30').seconds, 1800)
})

test('daily goals restart every day, including days without hours', () => {
  const entries = [entry('2026-12-28T23:30', 60), entry('2026-12-30T08:00', 10)]
  assert.deepEqual(summary(goal('daily', 60, '2026-12-28'), entries, '2026-12-30'), [
    ['2026-12-29', '2026-12-29', 0, false],
    ['2026-12-28', '2026-12-28', 60, true],
  ])
})

test('weekly goals run Monday to Sunday across the new year', () => {
  const entries = [entry('2026-12-28T09:00', 60), entry('2027-01-03T22:00', 60), entry('2027-01-04T09:00', 30)]
  const weekly = goal('weekly', 120, '2026-12-30')
  assert.deepEqual(summary(weekly, entries, '2027-01-03'), [])
  assert.deepEqual(summary(weekly, entries, '2027-01-04'), [['2026-12-28', '2027-01-03', 120, true]])
  assert.equal(goalProgress(weekly, entries, '2027-01-04').seconds, 1800)
  assert.equal(goalProgress(weekly, entries, '2027-01-04').daysLeft, 7)
})

test('monthly goals handle month lengths and clock changes', () => {
  const monthly = goal('monthly', 60, '2026-01-31')
  assert.deepEqual(goalHistory(monthly, [entry('2026-03-29T10:00', 60)], '2026-04-01').map((r) => [r.start, r.end, r.completed]), [
    ['2026-03-01', '2026-03-31', true],
    ['2026-02-01', '2026-02-28', false],
    ['2026-01-01', '2026-01-31', false],
  ])
  assert.equal(goalHistory(goal('daily', 60, '2026-01-01'), [], '2027-01-01').length, 365)
})

test('changing a goal keeps the results of past periods', () => {
  const entries = [entry('2026-12-15T09:00', 90), entry('2026-12-22T09:00', 90)]
  const weekly = goal('weekly', 60, '2026-12-14')
  assert.equal(editFromDate(weekly, 'weekly', '2026-12-23'), '2026-12-21')
  const raised: Goal = { id: 'g', versions: [...weekly.versions, { period: 'weekly', minutes: 120, from_date: '2026-12-21', topic_id: 'am', name: '', closed_on: null }] }
  assert.deepEqual(summary(raised, entries, '2026-12-28'), [
    ['2026-12-21', '2026-12-27', 90, false],
    ['2026-12-14', '2026-12-20', 90, true],
  ])
  assert.equal(editFromDate(weekly, 'daily', '2026-12-23'), '2026-12-23')
  const daily: Goal = { id: 'g', versions: [...weekly.versions, { period: 'daily', minutes: 30, from_date: '2026-12-23', topic_id: 'am', name: '', closed_on: null }] }
  assert.deepEqual(goalHistory(daily, entries, '2026-12-24').map((r) => r.period), ['daily', 'weekly'])
})

test('editing in the first period replaces the goal instead of adding a version', () => {
  assert.equal(editFromDate(goal('weekly', 60, '2026-12-23'), 'weekly', '2026-12-25'), '2026-12-23')
  assert.equal(editFromDate(goal('total', 60, '2026-12-01'), 'total', '2026-12-25'), '2026-12-01')
})

test('durations can be typed in any common format', () => {
  for (const text of ['6:30', '6-30', '6/30', '6.30', '6,30', '6 30', '6h30', '6h 30m', '6 h 30 min', '6 : 30', '6.5', '6,5h', '390m', ' 6:30 ']) {
    assert.equal(parseDuration(text), 390, text)
  }
  for (const [text, minutes] of [['6', 360], ['100', 6000], ['1000', 60000], ['6h', 360], ['6 hours', 360], [':45', 45], ['0:45', 45], ['45min', 45], ['0.5', 30], ['6:5', 365], ['1:90', 150], ['0', 0]] as const) {
    assert.equal(parseDuration(text), minutes, text)
  }
  for (const text of ['', 'abc', '-6', '6:300', '1:2:3', '6x30']) assert.equal(parseDuration(text), null, text)
  assert.equal(formatDurationInput(365), '6:05')
})

test('closed goals stop counting and are not recorded as missed', () => {
  const close = (item: Goal, closed_on: string): Goal => ({ ...item, versions: item.versions.map((version) => ({ ...version, closed_on })) })
  const entries = [entry('2026-12-15T09:00', 60), entry('2026-12-22T09:00', 60), entry('2026-12-24T09:00', 60)]
  const weekly = close(goal('weekly', 60, '2026-12-14'), '2026-12-23')
  assert.deepEqual(summary(weekly, entries, '2027-02-01'), [
    ['2026-12-21', '2026-12-27', 60, true],
    ['2026-12-14', '2026-12-20', 60, true],
  ])
  assert.equal(goalProgress(weekly, entries, '2027-02-01').seconds, 3600)
  assert.deepEqual(summary(close(goal('weekly', 120, '2026-12-21'), '2026-12-23'), entries, '2027-02-01'), [])
  assert.equal(goalProgress(close(goal('total', 600, '2026-12-01'), '2026-12-23'), entries, '2027-02-01').seconds, 7200)

  assert.equal(continuesWhenReopened(weekly, '2026-12-27'), true)
  assert.equal(continuesWhenReopened(weekly, '2026-12-28'), false)
  const reopened: Goal = { id: 'g', versions: [...weekly.versions, { period: 'weekly', minutes: 60, from_date: '2027-01-20', topic_id: 'am', name: '', closed_on: null }] }
  assert.deepEqual(summary(reopened, entries, '2027-02-01').map((result) => result[0]), ['2027-01-25', '2027-01-18', '2026-12-21', '2026-12-14'])
})
