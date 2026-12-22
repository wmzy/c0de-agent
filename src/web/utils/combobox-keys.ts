export type ComboboxKeyAction = 'next' | 'prev' | 'commit' | 'dismiss'

type ComboboxKeyboardEvent = { key: string }

export function comboboxKeyAction(e: ComboboxKeyboardEvent): ComboboxKeyAction | null {
  switch (e.key) {
    case 'ArrowDown':
      return 'next'
    case 'ArrowUp':
      return 'prev'
    case 'Enter':
      return 'commit'
    case 'Escape':
      return 'dismiss'
    default:
      return null
  }
}
