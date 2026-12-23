import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { initLocale, LocaleProvider } from './i18n'
import { initOverlayScroll } from './lib/runtime.ts'
import { initTheme } from './lib/theme.ts'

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
