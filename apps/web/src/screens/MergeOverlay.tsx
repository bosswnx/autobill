import type { MergeChoice } from '@autobill/shared'
import { useState } from 'react'
import { Overlay } from '../components/Overlay'
import { useI18n } from '../i18n'

export function MergeOverlay({
  busy,
  onPick,
  onClose,
}: {
  busy: boolean
  onPick: (choice: MergeChoice) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const [choice, setChoice] = useState<MergeChoice | null>(null)
  const options = [
    { id: 'both', title: t.merge.bothTitle, detail: t.merge.bothDetail },
    { id: 'cloud', title: t.merge.cloudTitle, detail: t.merge.cloudDetail },
    { id: 'local', title: t.merge.localTitle, detail: t.merge.localDetail },
  ] as const
  const overwrite = choice && choice !== 'both'
  return (
    <Overlay onClose={onClose} busy={busy}>
      {(close) => (
        <div
          data-overlay-scroll
          className="anim-panel max-h-full w-full max-w-sm overflow-y-auto rounded-xl border border-line bg-page p-5"
        >
          <h2 className="text-lg font-semibold">{t.merge.title}</h2>
          <p className="mt-1 text-sm text-muted">{t.merge.hint}</p>
          <div className="mt-4 flex flex-col gap-2">
            {options.map((item) => (
              <button
                key={item.id}
                type="button"
                disabled={busy}
                aria-pressed={choice === item.id}
                onClick={() => setChoice(item.id)}
                className="rounded-lg border border-line-strong px-3 py-3 text-left transition-colors hover:bg-hover disabled:opacity-40 aria-pressed:border-accent aria-pressed:bg-field"
              >
                <span className="block font-medium">{item.title}</span>
                <span className="mt-1 block text-xs leading-relaxed text-muted">{item.detail}</span>
              </button>
            ))}
          </div>
          <div className="mt-4 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              className="rounded-md bg-field px-3 py-2 hover:bg-field-hover"
              disabled={busy}
              onClick={close}
            >
              {t.common.cancel}
            </button>
            <button
              type="button"
              disabled={busy || !choice}
              onClick={() => choice && onPick(choice)}
              className={`rounded-md px-3 py-2 text-accent-ink disabled:opacity-40 ${overwrite ? 'bg-danger' : 'bg-accent'}`}
            >
              {busy
                ? t.sync.syncing
                : choice === 'cloud'
                  ? t.merge.confirmCloud
                  : choice === 'local'
                    ? t.merge.confirmLocal
                    : t.common.confirm}
            </button>
          </div>
        </div>
      )}
    </Overlay>
  )
}
