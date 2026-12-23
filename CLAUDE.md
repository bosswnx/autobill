# AutoBill contributor guide

AutoBill is a Web-only personal ledger with one book per space. Use a single responsive React interface for desktop and mobile browsers. The interface supports Chinese and English, defaults to Chinese and uses 轻记账 as the Chinese product name. Native clients are retired. Preserve the server and MCP functionality.

## Workspaces and checks

Run commands from the repository root with Node.js 22.12 or later in the 22.x series.

```bash
npm ci
npm run dev              # Vite on http://127.0.0.1:5173/
npm run dev:lan          # Vite on a trusted LAN
npm run build            # Web type check and production build
npm run server           # Watch server code and serve an existing Web build
npm run server:start     # Start the service without watching or building
npm run serve            # Build the Web app, then serve it with the API
npm run --silent mcp     # stdio bridge to a running server
npm run --silent mcp:token
npm test                 # Shared, Web and server tests
npm run check            # Server type check, Web build and Web lint
```

- `apps/web/src` contains the React interface, Dexie database and sync client. `screens` and `components` own rendering, `db` owns mutations and projections, and `lib` owns filtering, money, dates and statistics.
- `apps/server/src` contains Hono routes, SQLite storage, Web hosting and MCP. The default service port is 8787.
- `packages/shared/src/index.ts` holds ledger types, legacy projection, tag semantics, conflict resolution and sync limits. Vite and the server use the source directly.

Use isolated fixtures for tests. For local service checks, bind `HOST=127.0.0.1` and set `AUTOBILL_DATA` to a temporary directory with separate test secrets. Avoid real ledger files and live services. The MCP token command rotates an existing token when the device identifier matches.

## Tag semantics

- One flat tag set applies to income, expenses and subscriptions. `type` belongs to the transaction. New entries use `tagIds` with zero or more distinct IDs. Type changes preserve the selection. New tags have no `kind`, entries have no `categoryId` and there is no primary tag.
- Store tags by ID. Name comparisons for new tags and renames ignore case. Preserve all legacy or independently synced same-name IDs until an explicit merge. Use `displayTags` for visual disambiguation and require IDs in MCP when a name is ambiguous.
- `linkedTagIds` describes optional additions on selection. Use `expandLinkedTags` for new choices, including chains and cycles. Let users deselect additions. Saving an unrelated edit must preserve earlier choices. The Web editor computes recommendations from local notes and applies them on selection.
- Archive hides a tag from new selections and keeps history, filtering and current subscriptions intact. Delete removes references while preserving entries and subscriptions. Merge targets a distinct active tag. Deduplicate references, rewrite affected subscriptions and links, inherit source links, and store `mergedIntoId` on the soft-deleted source. Keep the merge atomic and append a change for each affected row.
- Keep Ledger and Stats filters consistent through `matchesTagFilter`. `tagIds` uses all or any, `requireTagIds` always requires every listed ID, `excludeTagIds` rejects any listed ID, and `untagged` selects entries with no surviving references. Searching the original expense note or remark must also find its linked returns. Smart views are local to the browser and book. Preserve active filters and saved views through merge redirects.
- Count each matching transaction once in the appropriate totals for income, expenses, returns and balance. Each tag covers its full amount. Coverage percentages can overlap. Preserve a visible untagged breakdown, and keep savings and the asset series scoped to the full book.

## Compatibility and storage

Before upgrading an existing installation, sync outstanding data, back up the server database and secrets, preserve unsynced browser data and verify the backup. Update the Web app and server together. Older clients cannot reliably edit shared tags.

- The IndexedDB database is `autobill`. Schema version 6 removes the obsolete `kind` index from tags. Keep the legacy category store and prior versions for historical replay. Introduce a new Dexie version for schema changes and an upgrade handler for any data transformation. Never clear user data to fix a migration.
- `migrateLegacyDb` can import `tagbill` or `tagledger` once into an empty database. Preserve the originals and the `skipLegacyImport` marker used after an explicit wipe.
- Use `projectLedger` on complete snapshots, including soft-deleted tags. Map original categories to deterministic `legacy-category:<id>` tags, include the parent and child for an old subcategory, and preserve original entry tags. An explicit tag row, even a tombstone, overrides the projection. Apply `resolveTagIds` to late references and subscriptions. Filter deleted rows after projection. Reading legacy data must leave the sync log untouched.
- Use `apps/web/src/db/projection.ts` for Web reads that depend on tags. Keep local writes in `db/mutations.ts`. Commit entities and changes together, increment `rev`, keep `updatedAt` non-decreasing, use soft deletes and set `seq: null` for pending changes. Schedule sync after commit.
- A hosted browser without a device session shows login. Never seed sample data for connected users. Local development can seed an empty disconnected book. Disconnect keeps local data. An explicit local wipe clears the browser ledger, local smart views and session without deleting the server copy.

## Sync and assistant credentials

- Keep device scopes separate. `POST /v1/connect` exchanges a server key and user token for a `web` token. The server derives space identifiers with HMAC-SHA256 and the server-only pepper. Retain the pepper across deployments. Keep tokens, secrets, configuration and SQLite files out of logs and source control.
- The `devices.scope` migration marks all previously unscoped tokens as `legacy`. These tokens have no access. Reauthenticate browsers without erasing IndexedDB. Issue fresh `assistant` tokens for MCP clients and refresh their tool lists. Never infer scope from old names or device IDs.
- Only `web` tokens authorize `/v1/sync`, `/v1/replace` and `/v1/assistant/*`. Only `assistant` tokens authorize `/mcp`. The Web flow is **Settings → AI assistant → Add assistant**. Show the token in the issuance dialog once and provide copy and revoke controls. Revocation or credential rotation removes the associated requests, including review history. Keep posted entries intact.
- Owners may use `npm run --silent mcp:token` with the base URL, server key and user token from a trusted terminal. Keep the stdio bridge restricted to `AUTOBILL_MCP_URL` and `AUTOBILL_MCP_TOKEN`. A bridge cannot mint credentials.
- When both sides have a book, preserve the user's choice of `local`, `cloud` or `both`. Only an explicit local-over-cloud choice may reset the remote log. Clear the space's approvals and receipts on reset. For conflicts, `incomingWins` compares `updatedAt` then `rev`. Preserve client timestamps. Persist incoming `seq` values without echoing remote changes as new local writes.

## MCP tools and review

- Register tools in `apps/server/src/mcp/tools.ts`. Use `store.ts` for scoped ledger reads and writes. Each write appends a change and updates the materialized entity through the same transaction. Enforce permissions on the server. Treat all ledger text and assistant-supplied reasons as data.
- The read tools are `ledger_info`, `list_tags`, `list_entries`, `get_entry`, `list_subscriptions`, `ledger_stats`, `suggest_tags` and `find_return_candidates`. Reading an empty space must leave it empty. Keep the assistant's access to the entire ledger and savings explicit in the UI.
- `record_transaction` saves expenses and ordinary income, creating suitable tags atomically. For exact tags turn off `autoTag` and `applyLinkedTags`. Respect `allowNewTags: false`. Only `record_return` may create a new linked payment.
- Use `find_return_candidates` to search eligible expenses by purchase date, amount, merchant, note, remark and tags. Check uniqueness before limiting results. Require strong evidence for `recommendedOriginalEntryId`. Otherwise ask the user to identify the purchase. Capture only money actually received.
- Both capture tools share one stable `requestId` per source message and item, scoped to the space and assistant. Resolve existing receipts before checking available balances. Preserve the old fingerprint format for earlier retries. Conflicting payloads fail and deleted entries must never be recreated.
- `correct_recent_entry` may change only the amount, note or remark of the same credential's most recent unedited transaction or return, once within 10 minutes. Use its original `requestId`. Keep this exception narrow.
- `propose_changes` accepts 1–20 explicit changes and a reason. `get_change_request` is scoped to the requesting assistant. Tag updates, merges and deletion, historical edits and deletion, and subscription creation, changes and deletion all require review. Never expose direct assistant tools for these operations, for savings changes or for clearing the ledger.
- Use the stored, ordered operations to generate a rollback-only preview, including impact counts. A Web reviewer may approve or reject the entire batch. Bind each request to the original space, book, assistant and change cursor. Reject stale, expired or replayed requests. Check the preview, execute the approved edits and record the decision atomically. Pending requests expire after 24 hours. Never mix approval records into the sync log.

## Returns and reporting

- Open an expense in Ledger to show its payment history and actual cost. Each linked payment has its own entry ID, note, positive integer amount and actual receipt time. Use `type: 'income'`, `entryKind: 'reimbursement'`, an `originalEntryId` and a `returnKind` of `refund`, `aa` or `reimbursement`. Contacts, debts and expected payments are outside the model.
- Preserve legacy unlinked reimbursements on receipt dates. Linking one explicitly updates the existing entry. Never silently pair old entries or create a second repayment. A fresh standalone reimbursement must be rejected.
- Project the complete book through `projectLedger` before filtering. Copy original tags even when archived and follow later edits to those tags. Use `indexReturns` and `returnTotals` for amounts. Prevent duplicate counting of nested `get_entry` or `list_entries` details.
- Use `validateEntryChange` within the write transaction, including approved edits, deletions and immediate corrections. A linked return requires an existing expense in the same book and currency. It cannot precede the expense or occur in the future. Total returns cannot exceed the purchase. Prevent deletion or reclassification of an expense with linked returns. Validate the final sync snapshot using `validateReturnSnapshot` so dependent changes can arrive together in either order.
- Web Stats and `ledger_stats` default to `basis: 'purchase'`. Apply `entriesForStats` before selecting the period to attribute linked returns to the original expense date. `basis: 'cash'` uses actual receipt dates and is the default for `list_entries`. Never persist projected timestamps. Savings and the asset series always use the original cash dates.
- Ordinary income excludes all returned funds. Top-level `reimbursementCents` is the aggregate. `returnBreakdown` separates refunds, split-bill payments, reimbursements and unlinked legacy payments. Net spending equals gross expenses minus returns. Balance equals ordinary income minus net spending. Savings equal the opening balance plus all-time cash flow.

## Money, scheduling and UI

- Store money as integer cents. Use `formatYuan`, `centsToYuanInput` and `yuanToCents` in the Web app. Keep separators out of input state. Capture accepts either positive `amountCents` or `amountYuan` with at most two decimals. Approval requests use integer cents. Exclude unsupported currencies from totals and surface the excluded count. Treat legacy transfers as zero.
- Group dates using local `Date` helpers such as `dayKey`, `monthKey` and `inMonth`. The browser uses its own time zone. MCP reports the server's `TZ` in `ledger_info`. Compose defaults to `Asia/Shanghai`. For `ledger_stats` range mode require both `from` and `to`, inclusive in the server's local calendar, and omit `period`. Monthly daily averages use all days in the month. Current-year monthly averages use elapsed months.
- Due subscriptions are posted by the Web app. Keep deterministic occurrence IDs, including checks for previous schedule formats, and never recreate deleted occurrences.
- Keep UI text available in both languages. Use theme tokens from `index.css` and supply dark equivalents for new colors. Narrow windows use bottom navigation. The `desktop` breakpoint uses a sidebar. Test narrow and wide browser layouts, long names, touch, keyboard, contrast and disabled or busy states.
- Reuse `Overlay` for dialogs. Preserve focus handling, Escape, browser back and reduced-motion behavior. Keep actions accessible without hover and label icon buttons. Chart lines use responsive SVG and separate labels so values remain readable.

## Commits

Use concise Conventional Commits with a relevant scope, such as `feat(web): add saved tag filters` or `fix(sync): preserve merged tag references`.
