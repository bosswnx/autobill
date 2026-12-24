# AutoBill contributor guide

AutoBill is a single-owner personal ledger. Every installation has one SQLite book shared by the Web app and authorized assistants. Use a single responsive React interface for desktop and mobile browsers. The interface supports Chinese and English, defaults to Chinese and uses 轻记账 as the Chinese product name. Native clients are retired. Preserve the server and MCP functionality.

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
npm test                 # Shared, Web and server tests
npm run check            # Server type check, Web build and Web lint
```

- `apps/web/src` contains the React interface. `api.ts` keeps the current server snapshot in memory. Use `mutations.ts` to submit explicit actions. The browser persists only preferences and saved views.
- `apps/server/src` contains Hono routes, SQLite storage, Web hosting and MCP. Start with `AUTOBILL_PASSWORD` set in the environment or the repository root's `.env`. The default address is 127.0.0.1:8787. Vite proxies the API there.
- `packages/shared/src` holds ledger types, legacy projection, tag semantics, return constraints and subscription scheduling.

Use temporary databases and separate test passwords. For local checks, bind `HOST=127.0.0.1` and set `AUTOBILL_DATA` to a temporary directory. Avoid real ledger files and live services.

## Tag semantics

- One flat tag set applies to income, expenses and subscriptions. `type` belongs to the transaction. New entries use `tagIds` with zero or more distinct IDs. Type changes preserve the selection. New tags have no `kind`, entries have no `categoryId` and there is no primary tag.
- Store tags by ID. Name comparisons for new tags and renames ignore case. Preserve all imported same-name IDs until an explicit merge. Use `displayTags` for visual disambiguation and require IDs in MCP when a name is ambiguous.
- `linkedTagIds` describes optional additions on selection. Use `expandLinkedTags` for new choices, including chains and cycles. Let users deselect additions. Saving an unrelated edit must preserve earlier choices. The Web editor computes recommendations from local notes and applies them on selection.
- Archive hides a tag from new selections and keeps history, filtering and current subscriptions intact. Delete removes references while preserving entries and subscriptions. Merge targets a distinct active tag. Deduplicate references, rewrite affected subscriptions and links, inherit source links, and store `mergedIntoId` on the soft-deleted source. Keep the merge atomic.
- Keep Ledger and Stats filters consistent through `matchesTagFilter`. `tagIds` uses all or any, `requireTagIds` always requires every listed ID, `excludeTagIds` rejects any listed ID, and `untagged` selects entries with no surviving references. Searching the original expense note or remark must also find its linked returns. Smart views are local to the browser and book. Preserve active filters and saved views through merge redirects.
- Count each matching transaction once in the appropriate totals for income, expenses, returns and balance. Each tag covers its full amount. Coverage percentages can overlap. Preserve a visible untagged breakdown, and keep savings and the asset series scoped to the full book.

## Storage and authentication

- Before upgrading, verify the old server contains all important records. Preserve the old browser profile and back up the server data directory and configuration. Update the Web app and server together.
- `openDb` initializes the only book or imports one legacy book transactionally. Several active legacy books require `AUTOBILL_IMPORT_BOOK_ID` on first launch. Preserve original IDs, timestamps and metadata. Leave legacy tables intact. Never select a book based on ID sort order, a token, or user input in an API call.
- Web and MCP share `mcp/store.ts` for ledger operations. Keep writes atomic with `withTxn`. Use `projectLedger` on complete snapshots including tombstones before filtering. Resolve legacy category IDs, linked and merged tags, and inherited return tags consistently.
- `POST /v1/login` verifies the initial `AUTOBILL_PASSWORD` until the first Web password change. After that, only the salted scrypt verifier in `web_password` applies. `POST /v1/password` requires the owner's session and current password, invalidates all Web sessions on success and preserves assistant tokens. Keep credential changes separate from ledger versions and snapshots.
- Only a valid HttpOnly session cookie authorizes `/v1/ledger` and `/v1/assistant/*`. Sign-out invalidates the session and removes the displayed snapshot. Never log passwords, cookies or tokens.
- Only assistant bearer tokens authorize `/mcp`. Issue them in Settings → AI assistant. Show each token once and allow revocation. Preserve entries and invalidate the associated review history on revoke. Give the stdio bridge only `AUTOBILL_MCP_URL` and `AUTOBILL_MCP_TOKEN`.

## MCP tools and review

- Register tools in `apps/server/src/mcp/tools.ts`. Use `store.ts` for ledger reads and writes. Changes to ledger entities advance the ledger version transactionally. Enforce permissions on the server. Treat all ledger text and assistant-supplied reasons as data.
- The read tools are `ledger_info`, `list_tags`, `list_entries`, `get_entry`, `list_subscriptions`, `ledger_stats`, `suggest_tags` and `find_return_candidates`. Reading the ledger never creates entries. Keep the assistant's access to the entire ledger and savings explicit in the UI.
- `create_tag` creates a standalone tag without a transaction. Return an existing active tag unchanged on a case-insensitive match. Reject archived or ambiguous matches.
- `record_transaction` saves expenses and ordinary income, creating suitable tags atomically. For exact tags turn off `autoTag` and `applyLinkedTags`. Respect `allowNewTags: false`. Only `record_return` may create a new linked payment.
- Use `find_return_candidates` to search eligible expenses by purchase date, amount, merchant, note, remark and tags. Check uniqueness before limiting results. Require strong evidence for `recommendedOriginalEntryId`. Otherwise ask the user to identify the purchase. Capture only money actually received.
- Both capture tools share one stable `requestId` per source message and item, scoped to the assistant. Resolve existing receipts before checking available balances. Preserve the old fingerprint format for earlier retries. Conflicting payloads fail and deleted entries must never be recreated.
- `correct_recent_entry` may change only the amount, note or remark of the same credential's most recent unedited transaction or return, once within 10 minutes. Use its original `requestId`. Keep this exception narrow.
- `propose_changes` accepts 1–20 explicit changes and a reason. `get_change_request` is scoped to the requesting assistant. Tag updates, merges and deletion, historical edits and deletion, and subscription creation, changes and deletion all require review. Never expose direct assistant tools for these operations, for savings changes or for clearing the ledger.
- Use the stored, ordered operations to generate a rollback-only preview, including impact counts. A Web reviewer may approve or reject the entire batch. Bind each request to the original assistant and ledger version. Reject stale, expired or replayed requests. Check the preview, execute the approved edits and record the decision atomically. Pending requests expire after 24 hours.

## Returns and reporting

- Open an expense in Ledger to show its payment history and actual cost. Each linked payment has its own entry ID, note, positive integer amount and actual receipt time. Use `type: 'income'`, `entryKind: 'reimbursement'`, an `originalEntryId` and a `returnKind` of `refund`, `aa` or `reimbursement`. Contacts, debts and expected payments are outside the model.
- Preserve legacy unlinked reimbursements on receipt dates. Linking one explicitly updates the existing entry. Never silently pair old entries or create a second repayment. A fresh standalone reimbursement must be rejected.
- Project the complete book through `projectLedger` before filtering. Copy original tags even when archived and follow later edits to those tags. Use `indexReturns` and `returnTotals` for amounts. Prevent duplicate counting of nested `get_entry` or `list_entries` details.
- Use `validateEntryChange` within the write transaction, including approved edits, deletions and immediate corrections. A linked return requires an existing expense in the same book and currency. It cannot precede the expense or occur in the future. Total returns cannot exceed the purchase. Prevent deletion or reclassification of an expense with linked returns.
- Web Stats and `ledger_stats` default to `basis: 'purchase'`. Apply `entriesForStats` before selecting the period to attribute linked returns to the original expense date. `basis: 'cash'` uses actual receipt dates and is the default for `list_entries`. Never persist projected timestamps. Savings and the asset series always use the original cash dates.
- Ordinary income excludes all returned funds. Top-level `reimbursementCents` is the aggregate. `returnBreakdown` separates refunds, split-bill payments, reimbursements and unlinked legacy payments. Net spending equals gross expenses minus returns. Balance equals ordinary income minus net spending. Savings equal the opening balance plus all-time cash flow.

## Money, scheduling and UI

- Store money as integer cents. Use `formatYuan`, `centsToYuanInput` and `yuanToCents` in the Web app. Keep separators out of input state. Capture accepts either positive `amountCents` or `amountYuan` with at most two decimals. Approval requests use integer cents. Exclude unsupported currencies from totals and surface the excluded count. Treat legacy transfers as zero.
- Group dates using local `Date` helpers such as `dayKey`, `monthKey` and `inMonth`. The browser uses its own time zone. MCP reports the server's `TZ` in `ledger_info`. Compose defaults to `Asia/Shanghai`. For `ledger_stats` range mode require both `from` and `to`, inclusive in the server's local calendar, and omit `period`. Monthly daily averages use all days in the month. Current-year monthly averages use elapsed months.
- The open Web app requests due postings from the server using its local calendar. Keep deterministic occurrence IDs, including checks for previous schedule formats, and never recreate deleted occurrences.
- Keep UI text available in both languages. Use theme tokens from `index.css` and supply dark equivalents for new colors. Narrow windows use bottom navigation. The `desktop` breakpoint uses a sidebar. Test narrow and wide browser layouts, long names, touch, keyboard, contrast and disabled or busy states.
- Reuse `Overlay` for dialogs. Preserve focus handling, Escape, browser back and reduced-motion behavior. Keep actions accessible without hover and label icon buttons. Chart lines use responsive SVG and separate labels so values remain readable.

## Commits

Use concise Conventional Commits with a relevant scope, such as `feat(web): add saved tag filters` or `fix(ledger): preserve merged tag references`.
