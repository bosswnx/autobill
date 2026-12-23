import { ChevronRight } from 'lucide-react'
import { useI18n } from '../i18n'
import { useChartScrub } from '../lib/chartScrub'
import { formatYuan } from '../lib/money'
import { formatShare, type SeriesPoint, type TagSlice } from '../lib/stats'
import type { CSSProperties, ReactNode } from 'react'
import { TagChip } from './TagChip'

const CHART_TOUCH = 'touch-pan-y select-none'

// Keep the end labels inside the plot on narrow screens.
function amountAnchor(position: number): string {
  if (position < 15) return 'left-0'
  if (position > 85) return 'right-0'
  return 'left-1/2 -translate-x-1/2'
}

function formatChartYuan(cents: number): string {
  return formatYuan(cents, { sign: cents < 0 ? 'auto' : 'never' })
}

export function BarChart({ points, color }: { points: SeriesPoint[]; color: string }) {
  const max = Math.max(0, ...points.map((point) => point.cents))
  const { index: scrubIndex, ref, pointerProps } = useChartScrub(points.length)
  const hover = scrubIndex !== null ? (points[scrubIndex] ?? null) : null
  const shown = hover ?? tallest(points)

  return (
    <div>
      <div
        ref={ref}
        className={`flex h-36 items-end gap-[2px] overflow-visible pt-5 ${CHART_TOUCH}`}
        {...pointerProps}
      >
        {points.map((point, index) => {
          const ratio = max > 0 ? point.cents / max : 0
          const active = shown?.key === point.key
          const bar = ratio > 0 ? Math.max(ratio * 124, 4) : 0
          return (
            <div
              key={point.key}
              title={`${point.label} ${formatYuan(point.cents, { sign: 'never' })}`}
              className="pointer-events-none relative flex h-full min-w-0 flex-1 items-end"
            >
              {active && (hover !== null || point.cents > 0) ? (
                <span
                  className={`absolute bottom-full z-10 mb-1 whitespace-nowrap text-[11px] tabular-nums text-muted ${amountAnchor(((index + 0.5) / points.length) * 100)}`}
                >
                  {formatYuan(point.cents, { sign: 'never' })}
                </span>
              ) : null}
              <span
                className="w-full rounded-t-[2px] transition-opacity duration-150"
                style={{
                  height: `${bar}px`,
                  background: color,
                  opacity: hover && !active ? 0.35 : 1,
                }}
              />
            </div>
          )
        })}
      </div>
      <AxisTicks points={points} highlightKeys={hover ? [hover.key] : []} />
    </div>
  )
}

export function LineChart({ points, color }: { points: SeriesPoint[]; color: string }) {
  const { t } = useI18n()
  const { index: scrubIndex, ref, pointerProps } = useChartScrub(points.length)
  if (points.length === 0) {
    return <p className="py-10 text-center text-sm text-muted">{t.stats.noData}</p>
  }

  const hover = scrubIndex !== null && scrubIndex < points.length ? scrubIndex : null
  const values = points.map((point) => point.cents)
  const lo = Math.min(...values)
  const hi = Math.max(...values)
  const pad = Math.max((hi - lo) * 0.12, 100)
  const min = lo - pad
  const max = lo < 0 && hi <= 0 ? Math.max(0, hi + pad) : hi + pad
  const span = max - min || 1
  const width = 320
  const height = 144
  const top = 8
  const bottom = 8
  const innerH = height - top - bottom
  const floor = top + innerH
  const zeroY = Math.min(floor, Math.max(top, top + ((max - 0) / span) * innerH))

  const slot = width / points.length
  const coords = points.map((point, index) => {
    const x = (index + 0.5) * slot
    const y = top + ((max - point.cents) / span) * innerH
    return { x, y, point }
  })
  const line = `0,${coords[0].y} ${coords.map((item) => `${item.x},${item.y}`).join(' ')} ${width},${coords[coords.length - 1].y}`
  const area = `0,${zeroY} ${line} ${width},${zeroY}`
  const end = coords.length - 1
  let high = 0
  let low = 0
  for (let i = 1; i < coords.length; i++) {
    if (coords[i].point.cents > coords[high].point.cents) high = i
    if (coords[i].point.cents < coords[low].point.cents) low = i
  }
  if (values[end] === hi) high = end
  if (values[end] === lo) low = end
  const marked = new Map<number, { dash: boolean; amount: boolean }>()
  // Prefer the selected amount, then the closing balance if labels would overlap.
  for (const index of [hover, end, high, low]) {
    if (index === null || marked.has(index)) continue
    const overlap = [...marked.entries()].some(
      ([other, flags]) =>
        flags.amount &&
        Math.abs(coords[index].y - coords[other].y) < 18 &&
        Math.abs(coords[index].x - coords[other].x) < 95,
    )
    marked.set(index, { dash: index === hover || index === high || index === low, amount: !overlap })
  }

  return (
    <div>
      <div ref={ref} className={`relative h-36 overflow-visible ${CHART_TOUCH}`} {...pointerProps}>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="none"
          className="pointer-events-none h-full w-full"
        >
          <polygon points={area} style={{ fill: color }} opacity="0.12" />
          {lo < 0 ? (
            <line
              x1="0"
              x2={width}
              y1={zeroY}
              y2={zeroY}
              style={{ stroke: color }}
              strokeOpacity="0.28"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          <polyline
            points={line}
            fill="none"
            style={{ stroke: color }}
            strokeWidth="1.6"
            strokeLinejoin="round"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {[...marked.entries()].map(([index, flags]) => (
          <LineMark
            key={coords[index].point.key}
            x={(coords[index].x / width) * 100}
            y={(coords[index].y / height) * 100}
            color={color}
            amount={flags.amount ? formatChartYuan(coords[index].point.cents) : null}
            dash={flags.dash}
          />
        ))}
      </div>
      <AxisTicks
        points={points}
        highlightKeys={[
          hover !== null ? coords[hover].point.key : '',
          coords[high].point.key,
          coords[low].point.key,
        ]}
      />
    </div>
  )
}

function LineMark({
  x,
  y,
  color,
  amount,
  dash,
}: {
  x: number
  y: number
  color: string
  amount: string | null
  dash: boolean
}) {
  return (
    <div className="pointer-events-none absolute inset-0 z-10">
      {dash ? (
        <div
          className="absolute border-l border-dashed"
          style={{
            left: `${x}%`,
            top: `${y}%`,
            bottom: 0,
            borderColor: color,
            transform: 'translateX(-50%)',
          }}
        />
      ) : null}
      <div className="absolute" style={{ left: `${x}%`, top: `${y}%` }}>
        <div className="-translate-x-1/2 -translate-y-1/2">
          {amount ? (
            <div
              className={`absolute bottom-full mb-1.5 whitespace-nowrap text-[11px] tabular-nums text-muted ${amountAnchor(x)}`}
            >
              {amount}
            </div>
          ) : null}
          <div className="size-1.5 rounded-full" style={{ background: color }} />
        </div>
      </div>
    </div>
  )
}

export function TagAmountList({
  slice,
  onSelectTag,
  onUntagged,
  remainderLabel,
}: {
  slice: TagSlice
  onSelectTag: (id: string) => void
  onUntagged?: () => void
  remainderLabel: string
}) {
  const { t } = useI18n()
  // A standalone repayment can make one tag negative. A percentage of a
  // near-zero or negative total would be misleading, so use a shared zero axis.
  const amounts = [slice.remainderCents, ...slice.items.map((item) => item.cents)]
  const signedScale = amounts.some((cents) => cents < 0 || cents > slice.total)
    ? Math.max(...amounts.map(Math.abs))
    : 0
  return (
    <div className="flex flex-col">
      {slice.items.map(({ tag, cents, count }) => (
        <CoverageRow
          key={tag.id}
          label={<TagChip tag={tag} size="sm" />}
          title={t.stats.drillTag(tag.name)}
          cents={cents}
          count={count}
          total={slice.total}
          signedScale={signedScale}
          color={tag.color}
          onClick={() => onSelectTag(tag.id)}
        />
      ))}
      {slice.remainderCount > 0 && (
        <CoverageRow
          label={<span className="text-xs text-muted">{remainderLabel}</span>}
          cents={slice.remainderCents}
          count={slice.remainderCount}
          total={slice.total}
          signedScale={signedScale}
          color="var(--color-chart-asset)"
          onClick={onUntagged}
        />
      )}
    </div>
  )
}

function CoverageRow({
  label,
  title,
  cents,
  count,
  total,
  signedScale,
  color,
  onClick,
}: {
  label: ReactNode
  title?: string
  cents: number
  count: number
  total: number
  signedScale: number
  color: string
  onClick?: () => void
}) {
  const { locale } = useI18n()
  const width = signedScale ? (Math.abs(cents) / signedScale) * 50 : total > 0 ? (cents / total) * 100 : 0
  const content = (
    <>
      <span className="flex w-full items-center justify-between gap-2">
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 [overflow-wrap:anywhere]">
          {label}
          <span className="text-xs text-muted">
            {locale === 'zh' ? `${count} 笔` : `${count} ${count === 1 ? 'entry' : 'entries'}`}
          </span>
        </span>
        <span className="flex shrink-0 items-baseline gap-1.5 tabular-nums">
          <span className={cents < 0 ? 'text-sm text-reimbursement' : 'text-sm'}>{formatYuan(cents)}</span>
          {!signedScale && total > 0 && (
            <span className="w-12 text-right text-xs text-muted">{formatShare(cents, total)}</span>
          )}
          {onClick && <ChevronRight size={13} className="self-center text-muted min-[520px]:hidden" />}
        </span>
      </span>
      <span className="relative block h-1.5 w-full overflow-hidden rounded-full bg-hover">
        {signedScale > 0 && <span className="absolute inset-y-0 left-1/2 w-px bg-muted" />}
        <span
          className="amount-bar-fill block h-full rounded-full"
          style={
            {
              width: `${width}%`,
              marginLeft: signedScale ? `${cents < 0 ? 50 - width : 50}%` : undefined,
              '--bar-color': color,
            } as CSSProperties
          }
        />
      </span>
    </>
  )
  const base = '-mx-2 flex flex-col gap-1.5 rounded-md px-2 py-2 text-left'
  return onClick ? (
    <button type="button" title={title} onClick={onClick} className={`${base} hover:bg-hover`}>
      {content}
    </button>
  ) : (
    <div className={base}>{content}</div>
  )
}

function AxisTicks({ points, highlightKeys = [] }: { points: SeriesPoint[]; highlightKeys?: string[] }) {
  const highlights: number[] = []
  for (const key of highlightKeys) {
    const index = points.findIndex((point) => point.key === key)
    if (index >= 0 && !highlights.some((item) => Math.abs(item - index) < 2)) highlights.push(index)
  }
  const tickEvery = points.length > 20 ? 5 : points.length > 12 ? 2 : 1
  const last = points.length - 1
  let lastRegular = 0
  for (let i = 0; i < last; i++) {
    if (i === 0 || (i + 1) % tickEvery === 0) lastRegular = i
  }
  const showLast = last - lastRegular >= 2

  return (
    <div className="relative mt-1.5 flex h-4 gap-[2px] overflow-visible text-[11px] tabular-nums text-muted">
      {points.map((point, index) => {
        const regular = index === 0 || (index + 1) % tickEvery === 0 || (index === last && showLast)
        const onTick =
          highlights.includes(index) ||
          (regular && (tickEvery === 1 || !highlights.some((item) => Math.abs(item - index) === 1)))
        return (
          <span key={point.key} className="relative min-w-0 flex-1 overflow-visible">
            {onTick ? (
              <span className="absolute left-1/2 top-0 -translate-x-1/2 whitespace-nowrap">
                {point.label}
              </span>
            ) : null}
          </span>
        )
      })}
    </div>
  )
}

function tallest(points: SeriesPoint[]): SeriesPoint | null {
  if (points.length === 0) return null
  return points.reduce((best, point) => (point.cents > best.cents ? point : best))
}
