/** Small presentation helpers shared by the chat UI. */

// Telegram-like avatar palette (readable with white initials, light and dark).
const AVATAR_COLORS = ['#e17076', '#eda86c', '#a695e7', '#7bc862', '#6ec9cb', '#65aadd', '#ee7aae']

export function avatarColor(seed: string | undefined | null): string {
  const s = seed || '?'
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length]
}

export function initialsOf(name: string | undefined | null): string {
  const words = (name || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  const first = Array.from(words[0])[0] || ''
  const second = words.length > 1 ? Array.from(words[1])[0] || '' : ''
  return (first + second).toUpperCase()
}

/** Accepts a Firestore Timestamp, {seconds}, Date, millis or ISO string. */
export function toDate(v: any): Date | null {
  if (!v) return null
  if (v instanceof Date) return v
  if (typeof v.toDate === 'function') return v.toDate()
  if (typeof v.seconds === 'number') return new Date(v.seconds * 1000)
  if (typeof v === 'number' || typeof v === 'string') {
    const d = new Date(v)
    return isNaN(d.getTime()) ? null : d
  }
  return null
}

export const localeFor = (lang?: string) => (lang === 'RU' ? 'ru-RU' : 'en-US')

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()

export function formatTime(d: Date, lang?: string): string {
  return d.toLocaleTimeString(localeFor(lang), { hour: '2-digit', minute: '2-digit' })
}

/** Chat-list style: 14:05 · Mon · 12 Mar · 12.03.24 */
export function formatListTime(v: any, lang?: string, now = new Date()): string {
  const d = toDate(v)
  if (!d) return ''
  const days = Math.round((startOfDay(now) - startOfDay(d)) / 86_400_000)
  if (days <= 0) return formatTime(d, lang)
  if (days < 7) return d.toLocaleDateString(localeFor(lang), { weekday: 'short' })
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(localeFor(lang), { day: 'numeric', month: 'short' })
  return d.toLocaleDateString(localeFor(lang), { day: '2-digit', month: '2-digit', year: '2-digit' })
}

const ONLINE_WINDOW = 5 * 60 * 1000

export function isOnline(lastSeenMs: number | undefined, now = Date.now()): boolean {
  return !!lastSeenMs && now - lastSeenMs < ONLINE_WINDOW
}

/** "online" · "last seen 5 minutes ago" · "last seen yesterday at 14:05" … */
export function formatLastSeen(lastSeenMs: number | undefined, lang?: string, now = Date.now()): string {
  const ru = lang === 'RU'
  if (!lastSeenMs) return ru ? 'был(а) недавно' : 'last seen recently'
  if (isOnline(lastSeenMs, now)) return ru ? 'в сети' : 'online'
  const mins = Math.floor((now - lastSeenMs) / 60_000)
  if (mins < 60) return ru ? `был(а) ${mins} мин. назад` : `last seen ${mins} minute${mins === 1 ? '' : 's'} ago`
  const d = new Date(lastSeenMs)
  const days = Math.round((startOfDay(new Date(now)) - startOfDay(d)) / 86_400_000)
  const time = formatTime(d, lang)
  if (days === 0) return ru ? `был(а) в ${time}` : `last seen at ${time}`
  if (days === 1) return ru ? `был(а) вчера в ${time}` : `last seen yesterday at ${time}`
  if (days < 7) return ru ? `был(а) ${days} дн. назад` : `last seen ${days} days ago`
  return ru ? 'был(а) давно' : 'last seen a long time ago'
}

/** One-line description of a message, used for previews, replies and pins. */
export function describeMessage(m: any): string {
  if (!m) return ''
  if (m.text) return m.text
  if (m.fileUrl) {
    if (m.fileType?.startsWith('audio/')) return '🎤 Voice message'
    if (m.fileType?.startsWith('image/')) return '🖼 Photo'
    if (m.fileType?.startsWith('video/')) return '🎬 Video'
    return `📎 ${m.fileName || 'File'}`
  }
  return 'Message'
}

export const isTouchDevice = () =>
  typeof window !== 'undefined' && window.matchMedia('(hover: none) and (pointer: coarse)').matches
