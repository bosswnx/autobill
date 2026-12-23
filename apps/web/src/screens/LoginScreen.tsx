import { Eye, EyeOff } from 'lucide-react'
import { useState, type SubmitEvent } from 'react'
import { describeError, login } from '../api'
import { BrandMark } from '../components/BrandMark'
import { LanguageSwitch } from '../components/LanguageSwitch'
import { useI18n } from '../i18n'

export function LoginScreen() {
  const { t } = useI18n()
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
        <form className="mt-8 flex flex-col gap-4" method="post" onSubmit={submit}>
          <div>
            <label htmlFor="password" className="text-sm font-medium text-muted">
              {t.login.password}
            </label>
            <div className="relative mt-1.5">
              <input
                id="password"
                name="password"
                type={shown ? 'text' : 'password'}
                onChange={() => setError(null)}
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                required
                disabled={busy}
                aria-describedby={error != null ? 'login-error' : undefined}
                className="min-h-11 w-full rounded-md border border-line-strong bg-page py-2 pl-3 pr-12 hover:bg-hover focus:border-accent"
              />
              <button
                type="button"
                aria-label={shown ? t.login.hide : t.login.show}
                disabled={busy}
                className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-md text-muted hover:text-ink"
                onClick={() => setShown(!shown)}
              >
                {shown ? <EyeOff size={17} /> : <Eye size={17} />}
              </button>
            </div>
          </div>
          {error != null && (
            <p id="login-error" role="alert" className="text-sm text-expense">
              {describeError(error)}
            </p>
          )}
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
