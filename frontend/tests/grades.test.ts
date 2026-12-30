import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatGrade, parseGrade } from '../src/grades.ts'

test('grades are out of 20 and can be typed as numbers, scores, or percentages', () => {
  for (const text of ['14.5', '14,5', ' 14.5 ', '14.5/20', '14,5 / 20', '29/40', '72.5%', '72,5 %']) {
    assert.equal(parseGrade(text), 1450, text)
  }
  for (const [text, value] of [['0', 0], ['20', 2000], ['20/20', 2000], ['100%', 2000], ['9.45', 945], ['1/3', 667]] as const) {
    assert.equal(parseGrade(text), value, text)
  }
  for (const text of ['', 'abc', '-5', '20.5', '72', '21/20', '101%', '5/0', '0/0', '1/2/3', '1 4']) {
    assert.equal(parseGrade(text), null, text)
  }
  assert.deepEqual([1450, 2000, 945, 0].map(formatGrade), ['14.5', '20', '9.45', '0'])
})
