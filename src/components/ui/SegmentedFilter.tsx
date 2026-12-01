// A row of filter buttons with counts — "名稱（N）" — that picks which part of
// a long list to show (docs/ui-guidelines.md §4). Arrow keys move between them.
export interface SegmentOption<K extends string> {
  id: K
  label: string
  count?: number
}

export function SegmentedFilter<K extends string>({
  options,
  value,
  onChange,
  label,
}: {
  options: SegmentOption<K>[]
  value: K
  onChange: (id: K) => void
  label: string
}) {
  const move = (e: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const next = options[(i + step + options.length) % options.length]
    onChange(next.id)
    const sib = e.currentTarget.parentElement?.children[(i + step + options.length) % options.length] as HTMLElement | undefined
    sib?.focus()
  }
  return (
    <div role="tablist" aria-label={label} className="flex flex-wrap gap-1.5">
      {options.map((o, i) => {
        const on = o.id === value
        return (
          <button
            key={o.id}
            type="button"
            role="tab"
            aria-selected={on}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.id)}
            onKeyDown={(e) => move(e, i)}
            className={`rounded-full border px-3 py-1 text-sm ${
              on
                ? 'border-indigo-600 bg-indigo-50 font-medium text-indigo-800 dark:border-indigo-400 dark:bg-indigo-950 dark:text-indigo-200'
                : 'border-gray-300 text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700'
            }`}
          >
            {o.label}
            {o.count !== undefined && <span className="tabular-nums">（{o.count}）</span>}
          </button>
        )
      })}
    </div>
  )
}
