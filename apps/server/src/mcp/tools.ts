import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { RETURN_KINDS } from '@autobill/shared'
import { z } from 'zod'
import { withTxn } from '../db.ts'
import { tagInput } from '../tag-schema.ts'
import { registerCaptureTools } from './capture.ts'
import { candidateSchema, findReturnCandidates } from './return-candidates.ts'
import { registerApprovalTools } from './approvals.ts'
import {
  type Agent,
  defaultPeriod,
  getEntry,
  getOrCreateTag,
  isValidPeriod,
  ledgerInfo,
  listEntries,
  listSubscriptions,
  listTags,
  stats,
} from './store.ts'

const dateRange = {
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('First local calendar day, inclusive.'),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .describe('Last local calendar day, inclusive.'),
}

const basis = z.enum(['purchase', 'cash']).optional()
const ledgerFilterShape = {
  originalEntryId: z.string().min(1).optional().describe('Only payments linked to this expense ID.'),
  returnKind: z.enum(RETURN_KINDS).optional().describe('Only linked returns of the given kind.'),
  entryKind: z
    .enum(['regular', 'reimbursement'])
    .optional()
    .describe('Separate reimbursements from ordinary cash flow.'),
  query: z
    .string()
    .optional()
    .describe('Case-insensitive note or remark substring. Includes returns on matched purchases.'),
  tagIds: z.array(z.string().min(1)).optional().describe('Filter by tag ids from list_tags.'),
  match: z.enum(['all', 'any']).optional().describe('Require all tagIds (default) or any of them.'),
  requireTagIds: z
    .array(z.string().min(1))
    .optional()
    .describe('Always require all of these additional tags.'),
  excludeTagIds: z.array(z.string().min(1)).optional().describe('Exclude entries with any of these tags.'),
  untagged: z.boolean().optional().describe('Only entries without tags. Do not combine with required tags.'),
}

function ok(value: Record<string, unknown>) {
  return {
    structuredContent: value,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify(value),
      },
    ],
  }
}

export function registerTools(server: McpServer, agent: Agent): void {
  /* ---------------------------- ledger ---------------------------- */

  server.registerTool(
    'ledger_info',
    {
      title: 'Ledger info',
      description:
        'Read the ledger: the single book, currency, current savings (assets), counts, and the ' +
        'server time and time zone. Call this first when you need ids or the current date.',
      annotations: { readOnlyHint: true },
    },
    async () => ok(ledgerInfo(agent)),
  )

  server.registerTool(
    'list_tags',
    {
      title: 'List tags',
      description: 'List shared tags, including usage counts and automatic links.',
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({
        query: z.string().optional().describe('Case-insensitive name substring.'),
        includeArchived: z.boolean().optional().describe('Include archived tags, default false.'),
      }),
    },
    async (args) => ok({ tags: listTags(agent, args.query, args.includeArchived) }),
  )

  server.registerTool(
    'create_tag',
    {
      title: 'Create a shared tag',
      description:
        'Create one tag without recording a transaction. Returns { tag, created }. ' +
        'A case-insensitive match returns the existing active tag unchanged with created=false. ' +
        'Use propose_changes for edits, restoration, merges and deletion.',
      inputSchema: tagInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => ok(withTxn(() => getOrCreateTag(agent, input))),
  )

  server.registerTool(
    'list_entries',
    {
      title: 'List entries',
      description:
        'List actual transactions. Income includes returned funds. Filter by entryKind regular to exclude them. ' +
        'Expense rows include linked payments and remainingCents. Returned funds include their originalEntry. ' +
        'Nested records provide context and should not be added to totals.',
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({
        month: z
          .string()
          .regex(/^\d{4}-\d{2}$/)
          .optional()
          .describe('Month key such as 2026-11 (local time).'),
        ...dateRange,
        basis: basis.describe(
          'Date filter and order. Default cash uses receipt dates. Purchase groups linked returns with their expense. Returned occurredAt always shows actual transaction time.',
        ),
        type: z.enum(['expense', 'income']).optional(),
        ...ledgerFilterShape,
        limit: z.number().int().min(1).max(500).optional().describe('Default 100, max 500.'),
        offset: z.number().int().min(0).optional(),
      }),
    },
    async (args) => ok({ entries: listEntries(agent, args) }),
  )

  server.registerTool(
    'get_entry',
    {
      title: 'Get entry',
      description:
        'Read an entry with its tags, original purchase or full list of linked returns and balance.',
      annotations: { readOnlyHint: true },
      inputSchema: { id: z.string().describe('Entry id.') },
    },
    async (args) => ok({ entry: getEntry(agent, args.id) }),
  )

  server.registerTool(
    'find_return_candidates',
    {
      title: 'Find the original expense for a payment',
      description:
        'Search outstanding purchases before recording a refund, AA receipt or reimbursement. ' +
        'Use known details only. The returned amount may be smaller than the original expense. ' +
        'If needsConfirmation is true, ask which candidate the user meant or request more details. ' +
        'A recommendedOriginalEntryId is offered only for a unique, strongly supported match.',
      annotations: { readOnlyHint: true, openWorldHint: false },
      inputSchema: candidateSchema,
    },
    async (args) => ok(findReturnCandidates(agent, args)),
  )

  server.registerTool(
    'ledger_stats',
    {
      title: 'Ledger statistics',
      description:
        'Gross expense, ordinary income, all returned funds (reimbursementCents), returnBreakdown by kind, ' +
        'netExpenseCents (out of pocket) and netCents (income minus net spending). ' +
        'Use from and to for any inclusive date range such as last week. Use period for a month or year. ' +
        'Each matching entry counts once. Tag totals overlap and share fields are percentages. ' +
        'Untagged entries are separate. Savings and asset series always use the full ledger and actual cash dates. ' +
        'excludedCurrencyCount is the number of unconverted foreign entries in the whole book.',
      annotations: { readOnlyHint: true },
      inputSchema: z.strictObject({
        ...dateRange,
        basis: basis.describe(
          'Default purchase attributes linked returns to the expense date. Cash uses actual receipt dates. Legacy unlinked repayments always use their receipt dates.',
        ),
        mode: z
          .enum(['month', 'year', 'range'])
          .optional()
          .describe('Default month, or range if from and to are present.'),
        period: z
          .string()
          .optional()
          .describe('YYYY-MM for month mode, YYYY for year mode. Defaults to the current period.'),
        includeSeries: z.boolean().optional().describe('Include the day/month series (default true).'),
        ...ledgerFilterShape,
        tagLimit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .optional()
          .describe('Top tags by income plus expense (default 20).'),
      }),
    },
    async (args) => {
      const range = args.from !== undefined || args.to !== undefined
      const mode = args.mode ?? (range ? 'range' : 'month')
      if (mode === 'range' && (!args.from || !args.to || args.period !== undefined)) {
        throw new Error('Provide both from and to, without period.')
      }
      if (range && mode !== 'range') throw new Error('Choose either from/to or a month/year.')
      const period = mode === 'range' ? args.from + '..' + args.to : (args.period ?? defaultPeriod(mode))
      if (mode !== 'range' && !isValidPeriod(mode, period)) {
        throw new Error(mode === 'month' ? 'period must be YYYY-MM' : 'period must be YYYY')
      }
      const result = stats(agent, mode, period, args)
      const tagLimit = args.tagLimit ?? 20
      return ok({
        ...result,
        from: args.from,
        to: args.to,
        reimbursementSeries: args.includeSeries === false ? undefined : result.reimbursementSeries,
        netExpenseSeries: args.includeSeries === false ? undefined : result.netExpenseSeries,
        expenseSeries: args.includeSeries === false ? undefined : result.expenseSeries,
        incomeSeries: args.includeSeries === false ? undefined : result.incomeSeries,
        assetSeries: args.includeSeries === false ? undefined : result.assetSeries,
        tagCount: result.tags.length,
        tags: result.tags.slice(0, tagLimit),
      })
    },
  )

  /* ------------------------- subscriptions ------------------------ */

  server.registerTool(
    'list_subscriptions',
    {
      title: 'List subscriptions',
      description: 'List recurring expenses/income with their schedule, enabled state, and next run time.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        includeDisabled: z.boolean().optional().describe('Default true.'),
      },
    },
    async (args) => ok({ subscriptions: listSubscriptions(agent, args.includeDisabled ?? true) }),
  )

  registerCaptureTools(server, agent)
  registerApprovalTools(server, agent)
}
