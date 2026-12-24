import { z } from 'zod'

// Both the Web editor and MCP create shared tags. Editing an existing tag
// (including its archive state) is a separate, owner-authorized operation.
export const tagInput = z.strictObject({
  name: z.string().trim().min(1).max(256).describe('Shared tag name, e.g. 旅行 or Travel.'),
  color: z
    .string()
    .regex(/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i)
    .optional()
    .describe('Hex color, e.g. #397b65. Omit to choose automatically.'),
  icon: z.string().max(256).nullable().optional().describe('Lucide icon name, e.g. plane.'),
  linkedTagIds: z
    .array(z.string().min(1).max(512))
    .optional()
    .describe('Active tag IDs to also select when choosing this new tag.'),
})

export type TagInput = z.infer<typeof tagInput>
