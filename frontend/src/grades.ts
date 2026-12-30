// Grades are stored as hundredths of a point out of 20, so 14.5 is 1450.
const MAX_GRADE = 2_000
export const PASSING_GRADE = 950

// Reads "14.5", "14,5", a score such as "29/40", or a percentage.
export function parseGrade(text: string): number | null {
  const match = /^(\d+(?:\.\d+)?|\.\d+)\s*(?:(%)|\/\s*(\d+(?:\.\d+)?|\.\d+))?$/.exec(text.trim().replaceAll(',', '.'))
  if (!match) return null
  const amount = Number(match[1])
  const total = match[2] ? 100 : Number(match[3] ?? 20)
  const grade = Math.round((amount / total) * MAX_GRADE)
  return grade >= 0 && grade <= MAX_GRADE ? grade : null
}

export function formatGrade(grade: number): string {
  return String(grade / 100)
}
