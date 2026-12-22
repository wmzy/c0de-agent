import { useEffect, useState } from 'react'
import { SyncedInput } from '@/components/SyncedControls.js'

function splitList(s: string, separator: string): string[] {
  return s
    .split(separator === ' ' ? /\s+/ : separator)
    .map((x) => x.trim())
    .filter(Boolean)
}

function CommaListInput({
  value,
  onCommit,
  separator = ',',
  placeholder,
  className,
  id,
  ariaLabel,
  disabled,
}: {
  value: string[]
  onCommit: (items: string[]) => void
  separator?: string
  placeholder?: string
  className?: string
  id?: string
  ariaLabel?: string
  disabled?: boolean
}) {
  const sep = separator === ' ' ? ' ' : ', '
  const [text, setText] = useState(value.join(sep))
  const joined = value.join(sep)
  useEffect(() => {
    setText((cur) => (splitList(cur, separator).join(sep) === joined ? cur : joined))
  }, [joined, sep, separator])
  return (
    <SyncedInput
      id={id}
      aria-label={ariaLabel}
      className={className}
      value={text}
      placeholder={placeholder}
      disabled={disabled}
      onChange={(v) => {
        setText(v)
        onCommit(splitList(v, separator))
      }}
    />
  )
}

export { CommaListInput }
