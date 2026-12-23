import { db } from './database'
import { ensureBookIfEmpty } from './seed'

export async function wipeAllLocalData(hosted = false): Promise<void> {
  const bookIds = await db.transaction('rw', db.tables, async () => {
    const ids = await db.books.toCollection().primaryKeys()
    await db.books.clear()
    await db.accounts.clear()
    await db.categories.clear()
    await db.tags.clear()
    await db.entries.clear()
    await db.subscriptions.clear()
    await db.changes.clear()
    await db.meta.clear()
    // Old databases are retained for recovery. Don't silently import them
    // again after the user explicitly cleared this browser's data.
    await db.meta.put({ key: 'skipLegacyImport' })
    return ids
  })
  try {
    for (const id of bookIds) localStorage.removeItem(`autobill.smartViews.${id}`)
  } catch {
    // localStorage can be unavailable in private browsing.
  }
  // Hosted sessions return to login. A new empty book would incorrectly
  // trigger the local/cloud merge prompt at the next login.
  if (!hosted) await ensureBookIfEmpty()
}
