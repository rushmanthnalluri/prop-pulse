/**
 * IconButton — a quiet icon-only action (DS 2.0). The icon is decorative;
 * `label` is the required accessible name (also shown as the hover tooltip).
 *
 *   <IconButton icon="close" label="Dismiss" onClick={dismiss} />
 *   <IconButton icon="external" label="Open report" variant="outline" />
 *
 * `variant`: 'ghost' (default — borderless, hover fill) or 'outline'
 * (hairline border, the .btn-secondary read). `size`: 'md' (28px hit area)
 * or 'sm' (22px, dense toolbars).
 */
import Icon from './Icon'

export default function IconButton({
  icon,
  label,
  onClick,
  disabled = false,
  variant = 'ghost',
  size = 'md',
  type = 'button',
  className,
  ...rest
}) {
  const classes = [
    'ui-icon-btn',
    `ui-icon-btn--${variant}`,
    size === 'sm' ? 'ui-icon-btn--sm' : null,
    className,
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <button
      type={type}
      className={classes}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 13 : 15} />
    </button>
  )
}
