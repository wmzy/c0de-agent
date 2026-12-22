import { useCallback, useEffect, useRef, useState } from 'react'

export function useOverflow(threshold = 300) {
  const ref = useRef<HTMLDivElement>(null)
  const [overflowing, setOverflowing] = useState(false)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const check = () => setOverflowing(el.scrollHeight > threshold)
    check()
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [threshold])

  const toggle = useCallback(() => setExpanded((v) => !v), [])
  return { ref, overflowing, expanded, toggle }
}
