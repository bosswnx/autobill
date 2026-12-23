import { serve } from '@hono/node-server'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url))
if (existsSync(envFile)) process.loadEnvFile(envFile)
const config = loadConfig()
openDb(config.dbPath, config.importBookId)
const app = createApp(config.password, config.webRoot)
serve({ fetch: app.fetch, hostname: config.host, port: config.port }, ({ port }) => {
  console.log(`AutoBill  http://${config.host}:${port}`)
  if (!config.webRoot) console.log('API only. Run npm run build to serve the Web app.')
})
