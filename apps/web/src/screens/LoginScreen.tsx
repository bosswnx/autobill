import { useState, type SubmitEvent } from 'react'
import { describeError, login, useSession } from '../api'
import { BrandMark } from '../components/BrandMark'
import { LanguageSwitch } from '../components/LanguageSwitch'
import { PasswordField } from '../components/PasswordField'
import { useI18n } from '../i18n'

export function LoginScreen() {
  const { t } = useI18n()
  const { passwordChanged } = useSession()
  const [shown, setShown] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    const password = new FormData(event.currentTarget).get('password')
    if (typeof password !== 'string' || !password) return
    setShown(false)
    setBusy(true)
    setError(null)
    try {
      await login(password)
    } catch (err) {
      setError(err)
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-svh flex-col items-center justify-center pt-[calc(2rem+var(--sat))] pb-[calc(2rem+var(--sab))] pl-[calc(1.25rem+var(--sal))] pr-[calc(1.25rem+var(--sar))]">
      <div className="anim-page w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2 text-base font-medium">
          <BrandMark className="size-8 shrink-0" />
          {t.appName}
        </div>
        <h1 className="text-[40px] leading-none font-bold tracking-[-0.03em]">{t.login.title}</h1>
        {passwordChanged && (
          <p role="status" className="mt-4 text-sm text-income">
            {t.changePassword.success}
          </p>
        )}
        <form
          className="mt-8 flex flex-col gap-4"
          method="post"
          onChange={() => setError(null)}
          onSubmit={submit}
        >
          <PasswordField
            name="password"
            label={t.login.password}
            autoComplete="current-password"
            shown={shown}
            onToggle={() => setShown(!shown)}
            disabled={busy}
            error={error != null ? describeError(error) : undefined}
          />
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-md bg-accent px-3 py-2 text-sm font-medium text-accent-ink hover:opacity-90 disabled:opacity-50"
          >
            {busy ? t.login.verifying : t.login.enter}
          </button>
        </form>
        <div className="mt-10 flex justify-center">
          <LanguageSwitch />
        </div>
      </div>
    </main>
  )
}
