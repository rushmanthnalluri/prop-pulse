/**
 * Tabs — the complete APG tabs pattern (DS 2.0): roving tabindex, automatic
 * activation, Arrow/Home/End keys, and id-paired tab/tabpanel wiring.
 *
 *   const [tab, setTab] = useState('map')
 *   <Tabs
 *     label="Market views"
 *     active={tab}
 *     onChange={setTab}
 *     tabs={[
 *       { id: 'map', label: 'Map', panel: <MapPanel /> },
 *       { id: 'table', label: 'Table', count: 26, panel: <TablePanel /> },
 *     ]}
 *   />
 *
 * Tabs may carry an optional `count` (mono figure), `icon` (Icon registry
 * name), or `disabled` (skipped by arrow-key navigation). Every panel stays
 * mounted — inactive ones are `hidden` — so component state survives tab
 * switches. When `active` matches no tab the first tab is treated as
 * selected, so the tablist is never left without a tabbable stop.
 */
import { useId, useRef } from 'react'
import Icon from './Icon'

export default function Tabs({ label, tabs, active, onChange, className, idBase }) {
  const autoId = useId()
  const base = idBase ?? autoId
  const tabRefs = useRef([])

  const selectedId = tabs.some((tab) => tab.id === active) ? active : tabs[0]?.id
  const tabId = (id) => `${base}-tab-${id}`
  const panelId = (id) => `${base}-panel-${id}`

  const activate = (index) => {
    const tab = tabs[index]
    if (!tab || tab.disabled) return
    onChange(tab.id)
    tabRefs.current[index]?.focus()
  }

  const handleKeyDown = (event, index) => {
    const last = tabs.length - 1
    let next = null
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = index === last ? 0 : index + 1
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = index === 0 ? last : index - 1
    } else if (event.key === 'Home') {
      next = 0
    } else if (event.key === 'End') {
      next = last
    } else {
      return
    }
    event.preventDefault()
    /* Disabled tabs are skipped; the wrap-around guard stops at a full lap
       so an all-disabled list can never spin. */
    let candidate = next
    for (let lap = 0; lap < tabs.length; lap += 1) {
      if (!tabs[candidate]?.disabled) break
      candidate = candidate === last ? 0 : candidate + 1
    }
    activate(candidate)
  }

  return (
    <div className={['ui-tabs', className].filter(Boolean).join(' ')}>
      <div className="ui-tablist" role="tablist" aria-label={label}>
        {tabs.map((tab, index) => {
          const selected = tab.id === selectedId
          return (
            <button
              key={tab.id}
              ref={(element) => {
                tabRefs.current[index] = element
              }}
              type="button"
              role="tab"
              id={tabId(tab.id)}
              className={`ui-tab${selected ? ' ui-tab--selected' : ''}`}
              aria-selected={selected}
              aria-controls={panelId(tab.id)}
              tabIndex={selected ? 0 : -1}
              disabled={tab.disabled === true}
              onClick={() => onChange(tab.id)}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              {tab.icon && <Icon name={tab.icon} size={14} />}
              <span>{tab.label}</span>
              {tab.count != null && <span className="ui-tab-count">{tab.count}</span>}
            </button>
          )
        })}
      </div>
      {tabs.map((tab) => {
        const selected = tab.id === selectedId
        return (
          <div
            key={tab.id}
            role="tabpanel"
            id={panelId(tab.id)}
            className="ui-tabpanel"
            aria-labelledby={tabId(tab.id)}
            hidden={!selected}
            tabIndex={0}
          >
            {tab.panel}
          </div>
        )
      })}
    </div>
  )
}
