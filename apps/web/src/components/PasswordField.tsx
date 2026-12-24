import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { useI18n } from '../i18n'

type Props = {
  name: string
  label: string
  autoComplete: 'current-password' | 'new-password'
  shown: boolean
  onToggle: () => void
  disabled: boolean
  hint?: string
  error?: string
}

export function PasswordField({ name, label, autoComplete, shown, onToggle, disabled, hint, error }: Props) {
  const { t } = useI18n()
  const input = useRef<HTMLInputElement>(null)
  const descriptionId = name + '-description'
  useEffect(() => {
    if (error) input.current?.focus()
  }, [error])
  return (
    <div>
      <label htmlFor={name} className="text-sm font-medium text-muted">
        {label}
      </label>
      <div className="relative mt-1.5">
        <input
          ref={input}
          id={name}
          name={name}
          type={shown ? 'text' : 'password'}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          disabled={disabled}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? descriptionId : undefined}
          className="min-h-11 w-full rounded-md border border-line-strong bg-page py-2 pl-3 pr-12 hover:bg-hover focus:border-accent aria-invalid:border-expense"
        />
        <button
          type="button"
          aria-label={shown ? t.login.hide(label) : t.login.show(label)}
          disabled={disabled}
          className="absolute inset-y-0 right-0 grid w-11 place-items-center rounded-md text-muted hover:text-ink"
          onClick={onToggle}
        >
          {shown ? <EyeOff size={17} /> : <Eye size={17} />}
        </button>
      </div>
      {error ? (
        <p id={descriptionId} role="alert" className="mt-1 text-sm text-expense">
          {error}
        </p>
      ) : hint ? (
        <p id={descriptionId} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      ) : null}
    </div>
  )
}
