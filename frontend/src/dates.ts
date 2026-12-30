// Calendar days are local "YYYY-MM-DD" strings, which also sort chronologically.
export function localDateString(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function parseLocalDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(year, month - 1, day)
}

export function shiftDate(date: string, days: number): string {
  const shifted = parseLocalDate(date)
  shifted.setDate(shifted.getDate() + days)
  return localDateString(shifted)
}
