import { ReturnError } from '@autobill/shared'
import { useState } from 'react'
import { useI18n } from '../i18n'
import { Overlay } from './Overlay'

type Props = {
  busy: boolean
  disableSave?: boolean
  error: string
  onSave: () => Promise<boolean | undefined>
  onClose: () => void
  onDelete?: () => Promise<void>
  deleteTitle: string
  deleteHint: string
}

export function EditorActions({
  busy,
  disableSave,
  error,
  onSave,
  onClose,
  onDelete,
  deleteTitle,
  deleteHint,
}: Props) {
  const { t } = useI18n()
  const [confirm, setConfirm] = useState(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState('')

  async function run(remove = false) {
    if (busy || pending) return
    setPending(true)
    setFailed('')
    try {
      if (remove && onDelete) await onDelete()
      else if (!(await onSave())) {
        setPending(false)
        return
      }
      onClose()
    } catch (err) {
      setConfirm(false)
      setPending(false)
      setFailed(err instanceof ReturnError ? t.returns.errors[err.code] : t.common.failed)
    }
  }
  const disabled = busy || pending
  return (
    <div className="border-t border-line px-5 py-3 pb-[max(0.75rem,var(--sab))]">
      {(failed || error) && (
        <p role="alert" className="mb-2 text-sm text-expense">
          {error || failed}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {onDelete && (
          <button
            type="button"
            disabled={disabled}
            className="rounded-md px-2 py-2 text-sm text-expense hover:bg-hover"
            onClick={() => setConfirm(true)}
          >
            {t.common.delete}
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          className="ml-auto rounded-md bg-field px-4 py-2 text-sm hover:bg-field-hover"
          onClick={onClose}
        >
          {t.common.cancel}
        </button>
        <button
          type="button"
          disabled={disabled || disableSave}
          onClick={() => void run()}
          className="rounded-md bg-accent px-4 py-2 text-sm text-accent-ink hover:brightness-95 disabled:opacity-40"
        >
          {pending && !confirm ? t.common.saving : t.common.save}
        </button>
      </div>
      {confirm && (
        <Overlay onClose={() => setConfirm(false)} className="overlay-pad items-center">
          {(close) => (
            <div
              data-overlay-scroll
              className="anim-panel max-h-full w-full max-w-sm overflow-y-auto rounded-xl border border-line bg-page p-5"
            >
              <h2 className="text-lg font-semibold">{deleteTitle}</h2>
              <p className="mt-2 text-sm text-muted">{deleteHint}</p>
              <div className="mt-5 flex justify-end gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  className="rounded-md bg-field px-4 py-2 hover:bg-field-hover"
                  onClick={close}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  className="rounded-md bg-danger px-4 py-2 text-accent-ink"
                  onClick={() => void run(true)}
                >
                  {t.common.delete}
                </button>
              </div>
            </div>
          )}
        </Overlay>
      )}
    </div>
  )
}
