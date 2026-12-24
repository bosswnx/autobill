import { KeyRound, LogOut } from 'lucide-react'
import { useState } from 'react'
import { describeError, logout } from '../api'
import { LanguageSwitch } from '../components/LanguageSwitch'
import { SavingsSection } from '../components/SavingsEditor'
import { ThemeSwitch } from '../components/ThemeSwitch'
import { useBook, useSavingsInfo } from '../hooks/useLedger'
import { useI18n } from '../i18n'
import { AssistantPanel } from './AssistantPanel'
import { ChangePasswordDialog } from './ChangePasswordDialog'

const action =
  'inline-flex min-h-10 items-center gap-2 rounded-md bg-field px-3 py-2 text-sm hover:bg-field-hover disabled:opacity-50'

export function SettingsScreen({ pending }: { pending: number }) {
  const { t } = useI18n()
  const book = useBook()
  const { savings, excludedCurrencyCount } = useSavingsInfo(book)
  const [changingPassword, setChangingPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function signOut() {
    setBusy(true)
    setError('')
    try {
      await logout()
    } catch (err) {
      setError(describeError(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="shrink-0 whitespace-nowrap text-[40px] leading-none font-bold tracking-[-0.03em]">
          {t.settings.title}
        </h1>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={action} disabled={busy} onClick={() => setChangingPassword(true)}>
            <KeyRound size={16} />
            {t.changePassword.title}
          </button>
          <button type="button" className={action} disabled={busy} onClick={() => void signOut()}>
            <LogOut size={16} />
            {busy ? t.settings.signingOut : t.settings.signOut}
          </button>
        </div>
        {error && (
          <p role="alert" className="w-full text-sm text-expense">
            {error}
          </p>
        )}
      </header>
      {changingPassword && <ChangePasswordDialog onClose={() => setChangingPassword(false)} />}
      <AssistantPanel pending={pending} />
      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium text-muted">{t.settings.language}</h2>
        <LanguageSwitch />
      </section>
      <section className="flex flex-col gap-4">
        <h2 className="text-sm font-medium text-muted">{t.settings.theme}</h2>
        <ThemeSwitch />
      </section>
      {book && (
        <SavingsSection
          savings={savings}
          currency={book.currency}
          excludedCurrencyCount={excludedCurrencyCount}
        />
      )}
    </div>
  )
}
