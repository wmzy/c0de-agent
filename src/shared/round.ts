function roundTo(value: number, digits: number): number {
  return Number(
    new Intl.NumberFormat('en-US', {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      useGrouping: false,
    }).format(value),
  )
}

export { roundTo }
