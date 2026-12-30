import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatRgb, hexToHsv, hsvToHex, parseColor, randomColor } from '../src/colors.ts'

test('colors survive the trip through the wheel', () => {
  for (const hex of ['#bda7f5', '#ff0000', '#00ff00', '#0000ff', '#ffff00', '#000000', '#ffffff', '#808080', '#010203', '#f2a6a0']) {
    assert.equal(hsvToHex(hexToHsv(hex)), hex)
  }
  assert.equal(hsvToHex({ hue: 360, saturation: 1, value: 1 }), '#ff0000')
})

test('colors can be typed as RGB or hex', () => {
  for (const text of ['189, 167, 245', '189 167 245', '189,167,245', 'rgb(189, 167, 245)', '189/167/245', '#BDA7F5', 'bda7f5']) {
    assert.equal(parseColor(text), '#bda7f5', text)
  }
  assert.equal(parseColor('#fff'), '#ffffff')
  for (const text of ['', '256, 0, 0', '1, 2', '1, 2, 3, 4', 'purple', '#12345']) assert.equal(parseColor(text), null, text)
  assert.equal(formatRgb('#bda7f5'), '189, 167, 245')
})

test('random colors are valid and bright', () => {
  for (let index = 0; index < 500; index += 1) {
    const color = randomColor()
    assert.match(color, /^#[0-9a-f]{6}$/)
    assert.ok(hexToHsv(color).value >= 0.84)
  }
})
