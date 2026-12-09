/**
 * DataTable — the composed sortable table (DS 2.0): wires useSortable +
 * SortHeader into the .table-scroll/.table pattern so a page declares
 * columns and rows instead of repeating table chrome (SPEC §7.6 behaviour
 * unchanged — click cycles asc → desc → natural, natural order is the
 * caller's row order).
 *
 *   <DataTable
 *     caption="Comparable sales, ranked by similarity"
 *     rows={comps}
 *     rowKey={(row) => row.id}
 *     columns={[
 *       { key: 'sale_price', label: 'Price', numeric: true },
 *       { key: 'sold', label: 'Sold' },
 *       { key: 'note', label: 'Notes', sortable: false, render: (row) => row.note ?? '—' },
 *     ]}
 *   />
 *
 * Columns are sortable by default and sorting reads row[key] — keep the raw
 * value there when `render` formats for display. `zebra`/`sticky`/`tall`
 * opt into the existing .table-zebra/.table-sticky/.table-scroll--tall
 * frames; `caption` lands in a visually-hidden <caption>; `empty` renders
 * in a full-width row when there is nothing to show. Always pass `rowKey`
 * with stable row identity (the index fallback only suits static lists).
 */
import useSortable from '../shared/useSortable'
import SortHeader from '../shared/SortHeader'

export default function DataTable({
  columns,
  rows,
  rowKey,
  caption,
  zebra = false,
  sticky = false,
  tall = false,
  empty = 'No rows to show.',
  className,
}) {
  const { sorted, sort, toggleSort } = useSortable(rows)
  const list = Array.isArray(sorted) ? sorted : []

  const frameClass = [
    'table-scroll',
    tall ? 'table-scroll--tall' : null,
    zebra ? 'table-zebra' : null,
    className,
  ]
    .filter(Boolean)
    .join(' ')
  const tableClass = ['table', sticky ? 'table-sticky' : null].filter(Boolean).join(' ')
  const cellClass = (col) =>
    [col.numeric ? 'num' : null, col.className].filter(Boolean).join(' ') || undefined

  return (
    <div className={frameClass}>
      <table className={tableClass}>
        {caption && <caption className="visually-hidden">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((col) =>
              col.sortable === false ? (
                <th key={col.key} scope="col" className={cellClass(col)}>
                  {col.label}
                </th>
              ) : (
                <SortHeader
                  key={col.key}
                  label={col.label}
                  sortKey={col.key}
                  numeric={col.numeric === true}
                  sort={sort}
                  onToggle={toggleSort}
                  className={col.className}
                />
              ),
            )}
          </tr>
        </thead>
        <tbody>
          {list.length === 0 && (
            <tr>
              <td className="ui-table-empty" colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          )}
          {list.map((row, rowIndex) => (
            <tr key={rowKey ? rowKey(row, rowIndex) : rowIndex}>
              {columns.map((col) => (
                <td key={col.key} className={cellClass(col)}>
                  {col.render ? col.render(row, rowIndex) : (row?.[col.key] ?? '—')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
