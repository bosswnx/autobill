export function yuanToCents(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, '').replace(/¥/g, '')
  if (!trimmed || trimmed === '.' || trimmed === '-') return null
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return null
  return Math.round(value * 100)
}

export function centsToYuanInput(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  if (abs % 100 === 0) return `${sign}${abs / 100}`
  return `${sign}${(abs / 100).toFixed(2)}`
}

// Older records without an explicit currency were entered in the book currency.
export function sameCurrency(currency: string | undefined, bookCurrency: string): boolean {
  return !currency || currency.toUpperCase() === bookCurrency.toUpperCase()
}

export function currencyLabel(currency?: string): string {
  const code = currency?.toUpperCase() || 'CNY'
  return code === 'CNY' ? '¥' : code
}

export function formatYuan(
  cents: number,
  opts?: { sign?: 'auto' | 'never' | 'always'; currency?: string },
): string {
  const signMode = opts?.sign ?? 'auto'
  const symbol = currencyLabel(opts?.currency)
  const sign = signMode === 'never' ? '' : cents < 0 ? '-' : signMode === 'always' ? '+' : ''
  return sign + symbol + (symbol === '¥' ? '' : ' ') + formatYuanDigits(Math.abs(cents))
}

function formatYuanDigits(cents: number): string {
  const raw =
    cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(/0$/, '').replace(/\.$/, '')
  const [whole, fraction] = raw.split('.')
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return fraction ? `${grouped}.${fraction}` : grouped
}
