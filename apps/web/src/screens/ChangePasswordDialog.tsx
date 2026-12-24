import { useState, type SubmitEvent } from 'react'
import { ApiError, changePassword, describeError } from '../api'
import { Overlay } from '../components/Overlay'
import { PasswordField } from '../components/PasswordField'
import { useI18n } from '../i18n'

const fields = ['currentPassword', 'newPassword', 'confirmPassword'] as const
type Field = (typeof fields)[number]

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const { t } = useI18n()
  const text = t.changePassword
  const [shown, setShown] = useState<Field | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ field?: Field; message: string } | null>(null)

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const data = new FormData(event.currentTarget)
    const current = String(data.get('currentPassword') ?? '')
    const next = String(data.get('newPassword') ?? '')
    setShown(null)
    if (!/\S/.test(next) || Array.from(next).length < 8) {
      return setError({ field: 'newPassword', message: t.api.weakPassword })
    }
    if (current === next) return setError({ field: 'newPassword', message: t.api.samePassword })
    if (next !== data.get('confirmPassword')) {
      return setError({ field: 'confirmPassword', message: text.mismatch })
    }

    setBusy(true)
    setError(null)
    try {
      await changePassword(current, next)
    } catch (err) {
      setBusy(false)
      const message = describeError(err)
      if (err instanceof ApiError && err.code === 'incorrect_current_password') {
        setError({ field: 'currentPassword', message })
      } else {
        setError({ message })
      }
    }
  }

  return (
    <Overlay busy={busy} onClose={onClose} className="overlay-pad items-center">
      {(close) => (
        <form
          data-overlay-scroll
          className="anim-panel max-h-full w-full max-w-md space-y-4 overflow-y-auto rounded-xl border border-line bg-page p-5"
          method="post"
          onChange={() => setError(null)}
          onSubmit={submit}
        >
          <header>
            <h2 className="text-lg font-semibold">{text.title}</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">{text.notice}</p>
          </header>
          {fields.map((field) => (
            <PasswordField
              key={field}
              name={field}
              label={text[field]}
              autoComplete={field === 'currentPassword' ? 'current-password' : 'new-password'}
              shown={shown === field}
              onToggle={() => setShown(shown === field ? null : field)}
              disabled={busy}
              hint={field === 'newPassword' ? text.hint : undefined}
              error={error?.field === field ? error.message : undefined}
            />
          ))}
          {error && !error.field && <p role="alert" className="text-sm text-expense">{error.message}</p>}
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={busy}
              className="min-h-11 rounded-md bg-field px-3 py-2 text-sm hover:bg-field-hover disabled:opacity-50"
              onClick={close}
            >
              {t.common.cancel}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="min-h-11 rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-50"
            >
              {busy ? t.common.saving : text.submit}
            </button>
          </div>
        </form>
      )}
    </Overlay>
  )
}
