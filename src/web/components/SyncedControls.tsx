import type { InputProps, SelectProps, TextareaProps } from 'haze-ui'
import { Input, Select, Textarea } from 'haze-ui'
import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { useControl } from 'react-use-control'

type SyncedInputProps = Omit<InputProps, 'value' | 'onChange'> & {
  value: string
  onChange: (value: string) => void
}

export function SyncedInput({ value, onChange, ...rest }: SyncedInputProps) {
  const [, setV, ctrl] = useControl(value)
  useEffect(() => {
    setV(value)
  }, [value, setV])
  return <Input value={ctrl} onChange={(e) => onChange(e.target.value)} {...rest} />
}

type SyncedSelectProps = Omit<SelectProps, 'value' | 'onChange' | 'onValuesChange'> & {
  value: string
  onValuesChange: (value: string) => void
  children: ReactNode
}

export function SyncedSelect({ value, onValuesChange, children, ...rest }: SyncedSelectProps) {
  const [, setV, ctrl] = useControl(value)
  useEffect(() => {
    setV(value)
  }, [value, setV])
  return (
    <Select value={ctrl} onValuesChange={(next) => onValuesChange(next as string)} {...rest}>
      {children}
    </Select>
  )
}

type SyncedTextareaProps = Omit<TextareaProps, 'value' | 'onChange'> & {
  value: string
  onChange: (value: string) => void
}

export function SyncedTextarea({ value, onChange, ...rest }: SyncedTextareaProps) {
  const [, setV, ctrl] = useControl(value)
  useEffect(() => {
    setV(value)
  }, [value, setV])
  return <Textarea value={ctrl} onChange={(e) => onChange(e.target.value)} {...rest} />
}
