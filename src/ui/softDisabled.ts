// Props for a button that stays focusable while disabled.
//
// A native `disabled` button drops focus to <body> when it becomes disabled
// while focused. Buttons that can become disabled right after being used
// (Reset, Step on the last tick, a choice that is no longer available) use
// aria-disabled instead: they stay focusable, screen readers announce them as
// dimmed, and their click handler does nothing.

export function softDisabled(disabled: boolean, onClick: () => void) {
  return {
    "aria-disabled": disabled,
    onClick: () => {
      if (!disabled) onClick();
    },
  };
}
