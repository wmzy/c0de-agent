type ImeKeyboardEvent = {
  isComposing?: boolean
  keyCode?: number
  nativeEvent?: ImeKeyboardEvent
}

export function isImeComposing(e: ImeKeyboardEvent): boolean {
  const target = e.nativeEvent ?? e
  return target.isComposing === true || target.keyCode === 229
}
