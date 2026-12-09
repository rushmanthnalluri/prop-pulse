/**
 * Menu — dropdown action menu (DS 2.0) on the APG menu-button pattern:
 * aria-haspopup/expanded/controls on the trigger, focus moves into the menu
 * on open (first item; last when opened with ArrowUp), Arrow/Home/End
 * navigation between items, Escape or an outside pointerdown closes, and
 * focus returns to the trigger on Escape/item activation (Tab closes and
 * lets focus travel naturally).
 *
 *   <Menu
 *     label="Row actions"
 *     trigger={<IconButton icon="chevron-down" label="Row actions" />}
 *     items={[
 *       { id: 'open', label: 'Open report', icon: 'external', onSelect: openReport },
 *       { id: 'delete', label: 'Delete', danger: true, onSelect: remove },
 *     ]}
 *   />
 *
 * The trigger is cloned with the menu-button props, so it must accept a ref
 * (any native element, or a React 19 function component that spreads its
 * props onto one — IconButton does). Items may set `disabled`, `icon` (Icon
 * registry name), or `danger`; `onSelect` fires, then the menu closes —
 * when the selection opens a dialog or moves focus itself, do it inside
 * `onSelect` and it wins over the default focus return.
 */
import { cloneElement, useEffect, useId, useRef, useState } from 'react'
import Icon from './Icon'

const ITEM_SELECTOR = '[role="menuitem"]:not([disabled])'

export default function Menu({ trigger, items, label, align = 'start', className }) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef(null)
  const triggerRef = useRef(null)
  const menuRef = useRef(null)
  const menuId = useId()
  /* Where focus lands when the menu opens — 'last' only via ArrowUp. */
  const pendingFocusRef = useRef('first')

  const close = (returnFocus) => {
    setOpen(false)
    if (returnFocus) triggerRef.current?.focus()
  }

  // Move focus into the freshly opened menu.
  useEffect(() => {
    if (!open) return
    const menuItems = menuRef.current?.querySelectorAll(ITEM_SELECTOR)
    if (!menuItems?.length) return
    const index = pendingFocusRef.current === 'last' ? menuItems.length - 1 : 0
    menuItems[index]?.focus()
    pendingFocusRef.current = 'first'
  }, [open])

  // Outside pointerdown closes (mouse/touch/pen); keyboard paths are handled
  // in onKeyDown below. No focus return — the pointer has already moved on.
  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const openMenu = (focusTarget) => {
    if (trigger.props?.disabled) return
    pendingFocusRef.current = focusTarget
    setOpen(true)
  }

  const handleKeyDown = (event) => {
    if (!open) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        openMenu('first')
      } else if (event.key === 'ArrowUp') {
        event.preventDefault()
        openMenu('last')
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      /* Keep the Escape from bubbling into a containing Dialog/Menu — only
         the innermost layer closes per press. */
      event.stopPropagation()
      close(true)
      return
    }
    if (event.key === 'Tab') {
      /* Tab moves focus out of the menu (APG — no Tab cycling inside). The
         items are tabindex="-1", so once focus is parked back on the
         trigger the browser's default Tab lands on whatever follows it.
         Focus first, then close: the default action runs after this
         handler, and the unmounted items are skipped regardless. */
      triggerRef.current?.focus()
      close(false)
      return
    }
    const menuItems = menuRef.current ? [...menuRef.current.querySelectorAll(ITEM_SELECTOR)] : []
    if (menuItems.length === 0) return
    const current = menuItems.indexOf(document.activeElement)
    let next = null
    if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % menuItems.length
    else if (event.key === 'ArrowUp') next = current < 0 ? menuItems.length - 1 : (current - 1 + menuItems.length) % menuItems.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = menuItems.length - 1
    if (next !== null) {
      event.preventDefault()
      menuItems[next]?.focus()
    }
  }

  const handleTriggerClick = (event) => {
    trigger.props?.onClick?.(event)
    if (event.defaultPrevented || trigger.props?.disabled) return
    /* Focus is already on the trigger, so toggling shut needs no return. */
    setOpen((prev) => !prev)
  }

  /* React 19 keeps ref in props; compose with any ref the caller put on
     their trigger so neither handle is lost. */
  const composeTriggerRef = (element) => {
    triggerRef.current = element
    const existing = trigger.props?.ref
    if (typeof existing === 'function') existing(element)
    else if (existing) existing.current = element
  }

  const triggerElement = cloneElement(trigger, {
    ref: composeTriggerRef,
    'aria-haspopup': 'menu',
    'aria-expanded': open,
    'aria-controls': open ? menuId : undefined,
    onClick: handleTriggerClick,
  })

  return (
    <div
      className={['ui-menu', className].filter(Boolean).join(' ')}
      ref={rootRef}
      onKeyDown={handleKeyDown}
    >
      {triggerElement}
      {open && (
        <div
          className={`ui-menu-pop ui-menu-pop--${align}`}
          role="menu"
          id={menuId}
          aria-label={label}
          ref={menuRef}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              /* APG menu items are arrow-key targets, not Tab stops. */
              tabIndex={-1}
              className={`ui-menu-item${item.danger ? ' ui-menu-item--danger' : ''}`}
              disabled={item.disabled === true}
              onClick={() => {
                item.onSelect?.()
                close(true)
              }}
            >
              {item.icon && <Icon name={item.icon} size={14} />}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
