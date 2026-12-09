/**
 * SearchInput — labelled search field with a leading glyph and a clear
 * button (DS 2.0). Controlled with a value-style onChange so the clear
 * button needs no synthetic event:
 *
 *   const [query, setQuery] = useState('')
 *   <SearchInput label="Search neighborhoods" value={query} onChange={setQuery} />
 *
 * The label renders as .field-label; pass hideLabel in icon-rail contexts
 * (it stays in the accessibility tree via .visually-hidden). The clear
 * button appears once the value is non-empty, refocuses the input, and
 * reports via `onClear` when provided (onChange('') always fires). Escape
 * with a non-empty value clears instead of bubbling (e.g. into a Dialog's
 * close handler); the input skin reuses .field-input.
 */
import { useId, useRef } from 'react'
import Icon from './Icon'
import IconButton from './IconButton'

export default function SearchInput({
  label,
  hideLabel = false,
  value,
  onChange,
  onClear,
  onKeyDown,
  placeholder = 'Search…',
  disabled = false,
  id,
  name,
  autoComplete = 'off',
  className,
  inputRef,
  ...rest
}) {
  const autoId = useId()
  const inputId = id ?? autoId
  const innerRef = useRef(null)
  const clearable = !disabled && String(value ?? '') !== ''

  const setRefs = (element) => {
    innerRef.current = element
    if (typeof inputRef === 'function') inputRef(element)
    else if (inputRef) inputRef.current = element
  }

  const clear = () => {
    onChange?.('')
    onClear?.()
    innerRef.current?.focus()
  }

  const handleKeyDown = (event) => {
    onKeyDown?.(event)
    if (event.defaultPrevented) return
    if (event.key === 'Escape' && clearable) {
      event.stopPropagation()
      clear()
    }
  }

  return (
    <div className={['ui-search', className].filter(Boolean).join(' ')}>
      <label htmlFor={inputId} className={hideLabel ? 'visually-hidden' : 'field-label'}>
        {label}
      </label>
      <div className="ui-search-box">
        <Icon name="search" size={14} className="ui-search-icon" />
        <input
          ref={setRefs}
          id={inputId}
          type="search"
          className="field-input ui-search-input"
          value={value ?? ''}
          onChange={(event) => onChange?.(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          disabled={disabled}
          name={name}
          autoComplete={autoComplete}
          spellCheck={false}
          {...rest}
        />
        {clearable && (
          <IconButton
            icon="close"
            label="Clear search"
            size="sm"
            className="ui-search-clear"
            onClick={clear}
          />
        )}
      </div>
    </div>
  )
}
