export type Hsv = {
  // Degrees, 0 to 360.
  hue: number
  // 0 to 1.
  saturation: number
  value: number
}

function toHex(channels: number[]): string {
  return `#${channels.map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`
}

function channelsOf(hex: string): number[] {
  return [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16))
}

export function hsvToHex({ hue, saturation, value }: Hsv): string {
  return toHex([5, 3, 1].map((offset) => {
    const k = (offset + hue / 60) % 6
    return 255 * value * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)))
  }))
}

export function hexToHsv(hex: string): Hsv {
  const [red, green, blue] = channelsOf(hex).map((channel) => channel / 255)
  const value = Math.max(red, green, blue)
  const range = value - Math.min(red, green, blue)
  const sector = range === 0 ? 0
    : value === red ? ((green - blue) / range + 6) % 6
      : value === green ? (blue - red) / range + 2 : (red - green) / range + 4
  return { hue: sector * 60, saturation: value === 0 ? 0 : range / value, value }
}

export function formatRgb(hex: string): string {
  return channelsOf(hex).join(', ')
}

// Reads "189, 167, 245", "189 167 245", "rgb(189, 167, 245)", or a hex color.
export function parseColor(text: string): string | null {
  const value = text.trim().toLowerCase()
  const hex = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(value)
  if (hex) return `#${hex[1].length === 3 ? [...hex[1]].map((digit) => digit + digit).join('') : hex[1]}`
  const rgb = /^(?:rgb\s*\(\s*)?(\d{1,3})(?:\s*[,;/]\s*|\s+)(\d{1,3})(?:\s*[,;/]\s*|\s+)(\d{1,3})\s*\)?$/.exec(value)
  if (!rgb) return null
  const channels = rgb.slice(1).map(Number)
  return channels.every((channel) => channel <= 255) ? toHex(channels) : null
}

// Soft, bright colors that stay visible on the dark background.
export function randomColor(): string {
  return hsvToHex({
    hue: Math.random() * 360,
    saturation: 0.3 + Math.random() * 0.25,
    value: 0.85 + Math.random() * 0.12,
  })
}
