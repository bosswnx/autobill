import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { lockOverlayPage, unlockOverlayPage } from '../lib/overlayLock'
import { registerOverlayBack } from '../lib/overlayBack'

const EXIT_MS = 150
const escapeStack: Array<() => void> = []

type Props = {
  onClose: () => void
  children: (close: () => void) => ReactNode
  className?: string
  exitMs?: number
  busy?: boolean
}

export function Overlay({ onClose, children, className, exitMs = EXIT_MS, busy = false }: Props) {
  const layer = useRef<HTMLDivElement>(null)
  const labelId = useId()
  const [leaving, setLeaving] = useState(false)
  const close = useCallback(() => {
    if (!busy) setLeaving(true)
  }, [busy])
  const finish = useEffectEvent(onClose)
  useEffect(() => {
    if (!leaving) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const timer = window.setTimeout(() => finish(), reduce ? 0 : exitMs)
    return () => window.clearTimeout(timer)
  }, [leaving, exitMs])

  useEffect(() => registerOverlayBack(close), [close])

  useLayoutEffect(() => {
    const node = layer.current!
    const title = node.querySelector('h2')
    if (title) {
      if (!title.id) title.id = labelId
      node.setAttribute('aria-labelledby', title.id)
    }
    const focused = document.activeElement
    const previous = focused instanceof HTMLElement && !node.contains(focused) ? focused : null
    const siblings = Array.from(
      document.querySelectorAll<HTMLElement>('#root, .app-tabbar, .overlay-layer'),
    ).filter((element) => element !== node && !element.inert)
    for (const element of siblings) element.inert = true
    if (!node.contains(focused)) node.focus({ preventScroll: true })
    return () => {
      for (const element of siblings) element.inert = false
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [labelId])

  useEffect(() => {
    escapeStack.push(close)
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || escapeStack[escapeStack.length - 1] !== close) return
      if (event.key === 'Tab') {
        const controls = Array.from(
          layer.current!.querySelectorAll<HTMLElement>(
            'button:enabled, input:enabled, select:enabled, textarea:enabled, summary, [tabindex="0"]',
          ),
        ).filter((item) => item.tabIndex >= 0 && item.getClientRects().length)
        const first = controls[0]
        const last = controls.at(-1)
        const active = document.activeElement
        if (active === layer.current || active === (event.shiftKey ? first : last)) {
          event.preventDefault()
          const next = event.shiftKey ? last : first
          next?.focus()
        }
        return
      }
      if (event.key !== 'Escape') return
      event.preventDefault()
      close()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      const index = escapeStack.lastIndexOf(close)
      if (index !== -1) escapeStack.splice(index, 1)
      document.removeEventListener('keydown', onKey)
    }
  }, [close])

  useEffect(() => {
    lockOverlayPage()
    return () => unlockOverlayPage()
  }, [])

  return createPortal(
    <div
      ref={layer}
      role="dialog"
      aria-modal="true"
      aria-busy={busy}
      tabIndex={-1}
      className={`anim-overlay overlay-layer fixed z-50 flex justify-center bg-overlay ${
        leaving ? 'is-leaving' : ''
      } ${className ?? 'overlay-pad items-end sm:items-center'}`}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
    >
      {children(close)}
    </div>,
    document.body,
  )
}
