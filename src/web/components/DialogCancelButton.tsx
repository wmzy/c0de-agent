import { confirmBtn } from '@/components/confirmDialogStyles.js'

export function DialogCancelButton({
  onClick,
  disabled,
  testId,
  className,
}: {
  onClick: () => void
  disabled?: boolean
  testId?: string
  className?: string
}) {
  return (
    <button
      type="button"
      className={className ? `${confirmBtn} ${className}` : confirmBtn}
      onClick={onClick}
      disabled={disabled}
      data-testid={testId}
    >
      取消
    </button>
  )
}
