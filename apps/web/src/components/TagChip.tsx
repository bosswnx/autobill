import type { CSSProperties } from 'react'
import type { Tag } from '@autobill/shared'
import { TagIcon } from './TagIcon'

type Props = {
  tag: Tag
  active?: boolean
  count?: number
  size?: 'md' | 'sm'
  onClick?: () => void
}

export function TagChip({ tag, active, count, size = 'md', onClick }: Props) {
  const filled = Boolean(active)
  const className = [
    'tag-chip inline-flex items-center gap-1 rounded font-medium transition-[color,background-color,box-shadow] duration-150',
    filled ? 'is-filled' : '',
    size === 'sm' ? 'px-1 py-px text-xs' : 'px-1.5 py-0.5 text-base md:text-sm',
    onClick ? 'min-h-8 cursor-pointer touch-manipulation hover:brightness-90' : '',
  ].join(' ')
  const label = (
    <>
      {tag.icon ? <TagIcon name={tag.icon} /> : null}
      <span>
        {tag.name}
        {count !== undefined ? <span className="ml-1 text-xs tabular-nums">{count}</span> : null}
      </span>
    </>
  )

  const style = { '--tag-color': tag.color } as CSSProperties

  if (onClick) {
    return (
      <button type="button" className={className} style={style} aria-pressed={active} onClick={onClick}>
        {label}
      </button>
    )
  }

  return (
    <span className={className} style={style}>
      {label}
    </span>
  )
}
