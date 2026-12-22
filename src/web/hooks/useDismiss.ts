import { type RefObject, useEffect, useRef } from 'react'
import { useEscapeOnDocument } from '@/hooks/useEscapeOnDocument.js'

export function useDismiss(
  ref: RefObject<HTMLElement | null>,
  {
    open,
    onClose,
    escapeFocusRef,
  }: {
    open: boolean
    onClose: () => void
    escapeFocusRef?: RefObject<HTMLElement | null>
  },
): void {
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onCloseRef.current()
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [ref, open])

  useEscapeOnDocument(open, () => {
    onClose()
    escapeFocusRef?.current?.focus()
  })
}
