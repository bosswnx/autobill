import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { migrateLegacyDb } from './db/database.ts'
import { initLocale, LocaleProvider } from './i18n'
import { initOverlayScroll } from './lib/runtime.ts'
import { initTheme } from './lib/theme.ts'

async function boot(): Promise<void> {
  await migrateLegacyDb()
  initOverlayScroll()
  initTheme()
  initLocale()

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <LocaleProvider>
        <App />
      </LocaleProvider>
    </StrictMode>,
  )
}

void boot()
