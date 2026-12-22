export function messageOf(e: unknown): string {
  return (e as { message?: string } | null)?.message ?? (e instanceof Error ? e.message : String(e))
}

export function messageOfOr(e: unknown, fallback: string): string {
  return messageOf(e) || fallback
}
