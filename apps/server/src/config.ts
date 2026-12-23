import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(fileURLToPath(import.meta.url))

export function loadConfig(env = process.env) {
  const password = env.AUTOBILL_PASSWORD
  if (!password?.trim()) throw new Error('Set AUTOBILL_PASSWORD before starting AutoBill.')

  const dataDir = resolve(env.AUTOBILL_DATA || env.TAGBILL_DATA || env.TAGLEDGER_DATA || join(root, '..', 'data'))
  mkdirSync(dataDir, { recursive: true })
  const names = ['autobill.sqlite', 'tagbill.sqlite', 'tagledger.sqlite']
  const filename = names.find((name) => existsSync(join(dataDir, name))) ?? names[0]
  const web = resolve(env.AUTOBILL_WEB || join(root, '..', '..', 'web', 'dist'))
  return {
    port: Number(env.PORT || '8787'),
    host: env.HOST || '127.0.0.1',
    password,
    importBookId: env.AUTOBILL_IMPORT_BOOK_ID?.trim() || undefined,
    dbPath: join(dataDir, filename),
    webRoot: existsSync(join(web, 'index.html')) ? web : null,
  }
}
