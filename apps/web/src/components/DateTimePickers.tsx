import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { tapHaptic } from '../lib/haptic'
import { useI18n } from '../i18n'
import { calendarGridStyle, daysInMonth, formatMonthYear, nowIso, toDateInput, toTimeInput } from '../lib/time'
import { Overlay } from './Overlay'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function pickerShortcutClass(active: boolean): string {
  return active
    ? 'rounded-md px-3 py-1.5 text-sm text-faint disabled:opacity-100'
    : 'rounded-md bg-field px-3 py-1.5 text-sm text-ink transition-colors duration-150 hover:bg-field-hover'
}

const pickerCancelClass =
  'rounded-md bg-field px-3 py-1.5 text-sm text-ink transition-colors duration-150 hover:bg-field-hover'

const pickerConfirmClass =
  'rounded-md bg-accent px-4 py-1.5 text-sm text-accent-ink hover:brightness-95'

function wrap(n: number, max: number): number {
  return ((n % max) + max) % max
}

export function CompactPicker({
  type,
  value,
  display,
  ariaLabel,
  onChange,
  className,
  overlayClassName,
}: {
  type: 'date' | 'time'
  value: string
  display: string
  ariaLabel: string
  onChange: (value: string) => void
  className?: string
  overlayClassName?: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <>
      <button
        type="button"
        aria-label={ariaLabel + " " + display}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className={`inline-flex min-w-0 items-center rounded-md bg-field px-3 text-sm text-muted transition-colors duration-150 hover:bg-field-hover hover:text-ink ${className ?? ''}`}
      >
        <span className="truncate tabular-nums">{display}</span>
      </button>
      {open && (
        <Overlay onClose={() => setOpen(false)} className={overlayClassName ?? 'overlay-pad items-center'}>
          {(close) =>
            type === 'date' ? (
              <DatePickerPanel value={value} onPick={onChange} close={close} />
            ) : (
              <TimePickerPanel value={value} onPick={onChange} close={close} />
            )
          }
        </Overlay>
      )}
    </>
  )
}

function DatePickerPanel({
  value,
  onPick,
  close,
}: {
  value: string
  onPick: (value: string) => void
  close: () => void
}) {
  const { t } = useI18n()
  const [year, month] = value.split('-').map(Number)
  const [viewYear, setViewYear] = useState(year)
  const [viewMonth, setViewMonth] = useState(month)
  const today = toDateInput(nowIso())
  const [picked, setPicked] = useState(value)
  const viewKey = `${viewYear}-${pad2(viewMonth)}`
  const days = daysInMonth(viewKey)
  const firstWeekday = new Date(viewYear, viewMonth - 1, 1).getDay()

  function shift(delta: number) {
    const next = new Date(viewYear, viewMonth - 1 + delta, 1)
    setViewYear(next.getFullYear())
    setViewMonth(next.getMonth() + 1)
  }

  function selectDay(day: number) {
    setPicked(`${viewYear}-${pad2(viewMonth)}-${pad2(day)}`)
  }

  function selectToday() {
    const [nextYear, nextMonth] = today.split('-').map(Number)
    setViewYear(nextYear)
    setViewMonth(nextMonth)
    setPicked(today)
  }

  return (
    <div data-overlay-scroll className="anim-panel max-h-full overflow-y-auto w-full max-w-sm rounded-xl border border-line bg-page p-5">
      <h2 className="text-lg font-semibold">{t.pickers.dateTitle}</h2>
      <div className="mt-4 mb-2 flex items-center justify-between">
        <button
          type="button"
          className="flex size-8 items-center justify-center rounded text-lg text-muted hover:bg-hover"
          onClick={() => shift(-1)}
          aria-label={t.pickers.prevMonth}
        >
          ‹
        </button>
        <div className="text-sm font-semibold tabular-nums">
          {formatMonthYear(viewYear, viewMonth)}
        </div>
        <button
          type="button"
          className="flex size-8 items-center justify-center rounded text-lg text-muted hover:bg-hover"
          onClick={() => shift(1)}
          aria-label={t.pickers.nextMonth}
        >
          ›
        </button>
      </div>
      <div className="grid grid-cols-7 gap-1 text-center">
        {t.pickers.weekdays.map((day) => (
          <div key={day} className="py-1 text-[11px] text-faint">
            {day}
          </div>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-x-1 text-center" style={calendarGridStyle(firstWeekday, days)}>
        {Array.from({ length: firstWeekday }, (_, index) => (
          <div key={`blank-${index}`} />
        ))}
        {Array.from({ length: days }, (_, index) => {
          const day = index + 1
          const key = `${viewYear}-${pad2(viewMonth)}-${pad2(day)}`
          const active = key === picked
          const isToday = key === today
          return (
            <button
              key={key}
              type="button"
              onClick={() => selectDay(day)}
              className={`flex h-full w-full items-center justify-center rounded text-sm tabular-nums transition-colors duration-150 ${
                active
                  ? 'bg-accent text-accent-ink'
                  : isToday
                    ? 'text-accent hover:bg-hover'
                    : 'text-ink hover:bg-hover'
              }`}
            >
              {day}
            </button>
          )
        })}
      </div>
      <div className="mt-5 flex items-center justify-between">
        <button
          type="button"
          disabled={picked === today}
          aria-pressed={picked === today}
          onClick={selectToday}
          className={pickerShortcutClass(picked === today)}
        >
          {t.common.today}
        </button>
        <div className="flex gap-1">
          <button type="button" className={pickerCancelClass} onClick={close}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className={pickerConfirmClass}
            onClick={() => {
              onPick(picked)
              close()
            }}
          >
            {t.common.confirm}
          </button>
        </div>
      </div>
    </div>
  )
}

function TimePickerPanel({
  value,
  onPick,
  close,
}: {
  value: string
  onPick: (value: string) => void
  close: () => void
}) {
  const { t } = useI18n()
  const [hourPart, minutePart] = value.split(':').map(Number)
  const [hour, setHour] = useState(Number.isFinite(hourPart) ? hourPart : 0)
  const [minute, setMinute] = useState(Number.isFinite(minutePart) ? minutePart : 0)

  const picked = `${pad2(hour)}:${pad2(minute)}`
  const now = toTimeInput(nowIso())

  return (
    <div data-overlay-scroll className="anim-panel max-h-full overflow-y-auto w-full max-w-sm rounded-xl border border-line bg-page p-5">
      <h2 className="text-lg font-semibold">{t.pickers.timeTitle}</h2>
      <div className="mt-4 flex items-center justify-center gap-14">
        <div className="relative">
          <WheelColumn length={24} value={hour} onChange={setHour} ariaLabel={t.pickers.hour} />
          <span className="pointer-events-none absolute top-1/2 left-full ml-1.5 -translate-y-1/2 text-sm text-muted">
            {t.pickers.hour}
          </span>
        </div>
        <div className="relative">
          <WheelColumn length={60} value={minute} onChange={setMinute} ariaLabel={t.pickers.minute} />
          <span className="pointer-events-none absolute top-1/2 left-full ml-1.5 -translate-y-1/2 text-sm text-muted">
            {t.pickers.minute}
          </span>
        </div>
      </div>
      <div className="mt-5 flex items-center justify-between">
        <button
          type="button"
          disabled={picked === now}
          aria-pressed={picked === now}
          onClick={() => {
            const [nextHour, nextMinute] = now.split(':').map(Number)
            setHour(nextHour)
            setMinute(nextMinute)
          }}
          className={pickerShortcutClass(picked === now)}
        >
          {t.common.now}
        </button>
        <div className="flex gap-1">
          <button type="button" className={pickerCancelClass} onClick={close}>
            {t.common.cancel}
          </button>
          <button
            type="button"
            className={pickerConfirmClass}
            onClick={() => {
              onPick(picked)
              close()
            }}
          >
            {t.common.confirm}
          </button>
        </div>
      </div>
    </div>
  )
}

const WHEEL_ITEM = 40
const WHEEL_VISIBLE = 5
const WHEEL_COPIES = 5

function WheelColumn({
  length,
  value,
  onChange,
  ariaLabel,
}: {
  length: number
  value: number
  onChange: (value: number) => void
  ariaLabel: string
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const lastValue = useRef(value)
  const dragged = useRef(false)

  useLayoutEffect(() => {
    const el = scroller.current
    if (!el || (el.scrollTop > 0 && lastValue.current === value)) return
    const copy = Math.floor(WHEEL_COPIES / 2)
    el.scrollTop = (copy * length + wrap(value, length)) * WHEEL_ITEM
    lastValue.current = value
  }, [length, value])

  useEffect(() => {
    const wheel = scroller.current
    if (!wheel) return
    let settle = 0

    function recenter() {
      const target = scroller.current
      if (!target) return
      const index = Math.round(target.scrollTop / WHEEL_ITEM)
      const copy = Math.floor(index / length)
      if (copy !== 0 && copy !== WHEEL_COPIES - 1) return
      const mid = Math.floor(WHEEL_COPIES / 2)
      target.scrollTop = (mid * length + wrap(index, length)) * WHEEL_ITEM
    }

    function onScroll() {
      const target = scroller.current
      if (!target) return
      const next = wrap(Math.round(target.scrollTop / WHEEL_ITEM), length)
      if (next !== lastValue.current) {
        lastValue.current = next
        onChange(next)
        tapHaptic()
      }
      window.clearTimeout(settle)
      settle = window.setTimeout(recenter, 80)
    }

    wheel.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      wheel.removeEventListener('scroll', onScroll)
      window.clearTimeout(settle)
    }
  }, [length, onChange])

  useEffect(() => {
    const wheel = scroller.current
    if (!wheel) return

    let dragging = false
    let lastY = 0
    const threshold = 4

    function onPointerDown(event: PointerEvent) {
      const target = scroller.current
      if (!target || event.pointerType === 'touch' || event.button !== 0) return
      dragging = true
      dragged.current = false
      lastY = event.clientY
    }

    function onPointerMove(event: PointerEvent) {
      const target = scroller.current
      if (!target || !dragging) return
      const dy = event.clientY - lastY
      if (!dragged.current) {
        if (Math.abs(dy) < threshold) return
        target.setPointerCapture(event.pointerId)
        dragged.current = true
        target.classList.add('is-dragging')
      }
      lastY = event.clientY
      target.scrollTop -= dy
      event.preventDefault()
    }

    function onPointerUp() {
      const target = scroller.current
      if (!target || !dragging) return
      dragging = false
      target.classList.remove('is-dragging')
    }

    function onSelectStart(event: Event) {
      event.preventDefault()
    }

    wheel.addEventListener('pointerdown', onPointerDown)
    wheel.addEventListener('pointermove', onPointerMove)
    wheel.addEventListener('pointerup', onPointerUp)
    wheel.addEventListener('pointercancel', onPointerUp)
    wheel.addEventListener('selectstart', onSelectStart)
    return () => {
      wheel.removeEventListener('pointerdown', onPointerDown)
      wheel.removeEventListener('pointermove', onPointerMove)
      wheel.removeEventListener('pointerup', onPointerUp)
      wheel.removeEventListener('pointercancel', onPointerUp)
      wheel.removeEventListener('selectstart', onSelectStart)
      wheel.classList.remove('is-dragging')
    }
  }, [])

  const items = Array.from({ length: WHEEL_COPIES * length }, (_, index) => wrap(index, length))

  return (
    <div
      className="relative w-14 overflow-hidden"
      style={{ height: WHEEL_ITEM * WHEEL_VISIBLE }}
    >
      <div className="pointer-events-none absolute inset-x-0 top-1/2 z-10 h-10 -translate-y-1/2 rounded-lg bg-active" />
      <div
        ref={scroller}
        data-overlay-scroll
        tabIndex={0}
        role="spinbutton"
        aria-valuemin={0}
        aria-valuemax={length - 1}
        aria-label={ariaLabel}
        aria-valuenow={value}
        className="picker-wheel h-full overflow-y-auto overscroll-contain outline-none"
        onKeyDown={(event) => {
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            onChange(wrap(value - 1, length))
          } else if (event.key === 'ArrowDown') {
            event.preventDefault()
            onChange(wrap(value + 1, length))
          }
        }}
      >
        {items.map((item, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="picker-wheel-item flex w-full items-center justify-center text-xl font-medium tabular-nums text-ink"
            onClick={() => {
              if (dragged.current) return
              onChange(item)
            }}
          >
            {pad2(item)}
          </div>
        ))}
      </div>
    </div>
  )
}
