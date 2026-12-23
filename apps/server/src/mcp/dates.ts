// Only accept a real calendar date. Date.parse alone rolls Feb 30 into March.
export function calendarDay(value: string): Date {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) throw new Error('expected YYYY-MM-DD')
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
    throw new Error('invalid calendar date: ' + value)
  }
  return date
}

export function isoFrom(input?: string): string {
  if (input === undefined) return new Date().toISOString()
  const match =
    /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(
      input.trim(),
    )
  if (!match) throw new Error('Use ISO 8601 or YYYY-MM-DD HH:mm.')
  const [, day, hh = '00', mm = '00', ss = '00', fraction = '', offset] = match
  const date = calendarDay(day)
  const ms = Number(fraction.padEnd(3, '0'))
  if (+hh > 23 || +mm > 59 || +ss > 59) throw new Error('invalid clock time')
  if (offset) {
    const instant = Date.parse(
      day + 'T' + hh + ':' + mm + ':' + ss + '.' + String(ms).padStart(3, '0') + offset,
    )
    if (!Number.isFinite(instant)) throw new Error('invalid UTC offset')
    return new Date(instant).toISOString()
  }
  date.setHours(+hh, +mm, +ss, ms)
  if (date.getHours() !== +hh || date.getMinutes() !== +mm) throw new Error('nonexistent local time')
  return date.toISOString()
}

export function dateBounds(from?: string, to?: string) {
  const start = from === undefined ? -Infinity : calendarDay(from).getTime()
  const end = to === undefined ? undefined : calendarDay(to)
  if (end && end.getTime() < start) throw new Error('from must not be after to')
  return { start, until: end ? end.setDate(end.getDate() + 1) : Infinity }
}
