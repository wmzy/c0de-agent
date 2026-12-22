import { type RefObject, useEffect } from 'react'

export function usePopoverScroll(
  ref: RefObject<HTMLElement | null>,
  activeIndex: number,
  open: boolean,
) {
  useEffect(() => {
    if (!open || activeIndex < 0) return
    const list = ref.current
    if (!list) return
    const el = list.querySelector<HTMLElement>('[aria-selected="true"]')
    el?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex, open, ref])
}
