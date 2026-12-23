import { DynamicIcon } from 'lucide-react/dynamic'
import { resolveTagIcon } from '../lib/tagIcon'

export function TagIcon({
  name,
  size = 12,
}: {
  name: string
  size?: number
}) {
  const id = resolveTagIcon(name)
  if (!id) return null
  return <DynamicIcon name={id} size={size} strokeWidth={1.15} aria-hidden />
}
