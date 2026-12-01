import { useState } from 'react'

// Shows the first items of a list and folds the rest behind 「顯示全部」, the
// same rule DataTable follows (docs/ui-guidelines.md §4).
export function ShowMore<T>({
  items,
  render,
  limit = 10,
  unit = '筆',
}: {
  items: T[]
  render: (shown: T[]) => React.ReactNode
  limit?: number
  unit?: string
}) {
  const [all, setAll] = useState(false)
  const shown = all ? items : items.slice(0, limit)
  return (
    <>
      {render(shown)}
      {items.length > limit && (
        <button type="button" onClick={() => setAll(!all)} className="mt-2 text-xs font-medium text-indigo-700 hover:underline dark:text-indigo-400">
          {all ? `只顯示前 ${limit} ${unit}` : `顯示全部 ${items.length} ${unit}`}
        </button>
      )}
    </>
  )
}
