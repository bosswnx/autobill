import { Delete as BackspaceIcon } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import type { AmountExpr } from '../lib/amountKeypad'
import {
  applyAmountKey,
  displayAmount,
  pressBackspace,
  pressClear,
  pressDigit,
  pressDot,
  pressEquals,
  pressToggleOp,
} from '../lib/amountKeypad'
import { tapHaptic } from '../lib/haptic'
import { currencyLabel, sameCurrency } from '../lib/money'

type Props = {
  expr: AmountExpr
  onChange: (next: AmountExpr) => void
  currency: string
  originalCurrency?: string
  bookCurrency?: string
  onCurrencyChange?: (currency: string) => void
}

const KEY =
  'amount-key flex h-[clamp(2.75rem,6.4dvh,3.5rem)] items-center justify-center rounded-md text-[22px] font-medium leading-none transition-colors duration-150'
const NUM = `${KEY} bg-field text-ink hover:bg-field-hover`
const OP = `${KEY} amount-key-op bg-key-op text-muted hover:bg-key-op-hover hover:text-ink`

const LONG_PRESS_MS = 450

export function AmountKeypad({
  expr,
  onChange,
  currency,
  originalCurrency,
  bookCurrency,
  onCurrencyChange,
}: Props) {
  const { t } = useI18n()
  const pad = useRef<HTMLDivElement>(null)
  const shown = displayAmount(expr)
  const handleKey = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
    if (isEditingField(event.target) || pad.current?.closest('[inert]')) return
    if (event.key === 'Escape') return
    if (event.key === 'Enter' && event.target instanceof Element && event.target.closest('button,summary'))
      return
    const next = applyAmountKey(expr, event.key)
    if (!next) return
    event.preventDefault()
    onChange(next)
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleKey(event)
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div ref={pad}>
      {onCurrencyChange &&
        bookCurrency &&
        originalCurrency &&
        !sameCurrency(originalCurrency, bookCurrency) && (
          <label className="mb-3 flex cursor-pointer items-start gap-2.5 rounded-md bg-field px-3 py-2">
            <input
              type="checkbox"
              checked={sameCurrency(currency, bookCurrency)}
              onChange={(event) => onCurrencyChange(event.target.checked ? bookCurrency : originalCurrency)}
              className="mt-0.5 size-4 shrink-0 cursor-pointer accent-accent"
              aria-label={t.entry.correctCurrency(bookCurrency)}
              aria-describedby="currency-hint"
            />
            <span className="flex min-w-0 flex-col gap-0.5 [overflow-wrap:anywhere]">
              <span className="text-sm font-medium">{t.entry.correctCurrency(bookCurrency)}</span>
              <span id="currency-hint" className="text-xs text-muted">
                {t.entry.currencyHint(originalCurrency)}
              </span>
            </span>
          </label>
        )}
      <div className="flex items-baseline gap-1 border-b border-line pb-2">
        <span className="max-w-1/3 text-2xl text-faint [overflow-wrap:anywhere]">
          {currencyLabel(currency)}
        </span>
        <div
          aria-live="polite"
          className={`min-w-0 [overflow-wrap:anywhere] ${shown.length > 12 ? 'text-2xl' : 'text-4xl'} font-semibold tracking-tight ${shown ? 'text-ink' : 'text-faint'}`}
        >
          {shown || '0'}
        </div>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-1.5">
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '1'))}>
          1
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '2'))}>
          2
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '3'))}>
          3
        </Key>
        <Key
          className={OP}
          aria-label={t.keypad.plusTimesHint}
          onClick={() => onChange(pressToggleOp(expr, '+', '*'))}
        >
          <DualOp primary="+" secondary="×" nextIsSecondary={expr.op === '+' && !expr.right} />
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '4'))}>
          4
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '5'))}>
          5
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '6'))}>
          6
        </Key>
        <Key
          className={OP}
          aria-label={t.keypad.minusDivHint}
          onClick={() => onChange(pressToggleOp(expr, '-', '/'))}
        >
          <DualOp primary="−" secondary="÷" nextIsSecondary={expr.op === '-' && !expr.right} />
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '7'))}>
          7
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '8'))}>
          8
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDigit(expr, '9'))}>
          9
        </Key>
        <Key
          className={OP}
          aria-label={t.keypad.backspaceHint}
          onClick={() => onChange(pressBackspace(expr))}
          onLongPress={() => onChange(pressClear())}
        >
          <BackspaceIcon className="size-[22px]" strokeWidth={2} />
        </Key>
        <Key className={`${NUM} col-span-2`} onClick={() => onChange(pressDigit(expr, '0'))}>
          0
        </Key>
        <Key className={NUM} onClick={() => onChange(pressDot(expr))}>
          .
        </Key>
        <Key
          className={`${KEY} amount-key-op bg-key-op text-ink hover:bg-key-op-hover`}
          onClick={() => onChange(pressEquals(expr))}
        >
          =
        </Key>
      </div>
    </div>
  )
}

function DualOp({
  primary,
  secondary,
  nextIsSecondary,
}: {
  primary: string
  secondary: string
  nextIsSecondary: boolean
}) {
  const idle = 'text-[13px] font-normal text-faint'
  return (
    <span className="flex items-center justify-center gap-2.5 leading-none">
      <span className={nextIsSecondary ? idle : 'text-ink'}>{primary}</span>
      <span className={nextIsSecondary ? 'text-ink' : idle}>{secondary}</span>
    </span>
  )
}

function Key({
  className,
  onClick,
  onLongPress,
  children,
  'aria-label': ariaLabel,
}: {
  className: string
  onClick: () => void
  onLongPress?: () => void
  children: ReactNode
  'aria-label'?: string
}) {
  const timer = useRef(0)
  const didLongPress = useRef(false)

  function clearTimer() {
    if (!timer.current) return
    window.clearTimeout(timer.current)
    timer.current = 0
  }

  return (
    <button
      type="button"
      aria-label={ariaLabel}
      onContextMenu={(event) => {
        if (onLongPress) event.preventDefault()
      }}
      onClick={() => {
        if (didLongPress.current) {
          didLongPress.current = false
          return
        }
        onClick()
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.dataset.pressed = 'true'
        tapHaptic()
        didLongPress.current = false
        if (!onLongPress) return
        timer.current = window.setTimeout(() => {
          timer.current = 0
          didLongPress.current = true
          onLongPress()
          tapHaptic()
        }, LONG_PRESS_MS)
      }}
      onPointerUp={(event) => {
        delete event.currentTarget.dataset.pressed
        clearTimer()
      }}
      onPointerCancel={(event) => {
        delete event.currentTarget.dataset.pressed
        clearTimer()
      }}
      onPointerLeave={(event) => {
        delete event.currentTarget.dataset.pressed
        clearTimer()
      }}
      className={className}
    >
      {children}
    </button>
  )
}

function isEditingField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target instanceof HTMLInputElement && target.type === 'checkbox') return false
  const tag = target.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true
  return target.isContentEditable
}
