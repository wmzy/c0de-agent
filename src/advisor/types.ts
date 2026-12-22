export type AdvisorSeverity = 'nit' | 'concern' | 'blocker'

export type AdvisorNote = {
  note: string
  severity: AdvisorSeverity
}
