import { LocaleContext } from './useI18n'
import { useEffect, useState, type ReactNode } from 'react'
import {
  catalogs,
  getLocale,
  setLocale as persistLocale,
  subscribeLocale,
  type Locale,
} from './store'

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(getLocale)

  useEffect(() => subscribeLocale(setLocaleState), [])

  return (
    <LocaleContext.Provider value={{ locale, setLocale: persistLocale, t: catalogs[locale] }}>
      {children}
    </LocaleContext.Provider>
  )
}
