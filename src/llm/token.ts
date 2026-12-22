const estimateTokens = (text: string): number => {
  if (text.length === 0) return 0
  const cjkCount = text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0
  const otherCount = text.length - cjkCount
  return Math.ceil(cjkCount * 2 + otherCount / 4)
}

export { estimateTokens }
