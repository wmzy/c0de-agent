export function subsequenceScore(query: string, target: string): number {
  if (query.length === 0) return 1
  if (target === query) return 100
  if (target.startsWith(query)) return 80
  if (target.includes(query)) return 60

  let qi = 0
  let gaps = 0
  let lastMatchIdx = -1
  for (let ti = 0; ti < target.length && qi < query.length; ti++) {
    if (query[qi] === target[ti]) {
      if (lastMatchIdx >= 0 && ti - lastMatchIdx > 1) gaps++
      lastMatchIdx = ti
      qi++
    }
  }
  if (qi !== query.length) return 0
  return Math.max(1, 40 - gaps * 5)
}

function basename(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? path : path.slice(idx + 1)
}

export function atEntryScore(query: string, path: string): number {
  const lowerQuery = query.toLowerCase()
  const lowerPath = path.toLowerCase()
  const name = basename(lowerPath)

  if (lowerQuery.endsWith('/')) {
    const rest = lowerPath.startsWith(lowerQuery) ? lowerPath.slice(lowerQuery.length) : null
    if (rest !== null && (rest === '' || !rest.includes('/'))) return 950
  }
  if (lowerQuery.length > 0 && name === lowerQuery) return 1000
  if (lowerQuery.length > 0 && name.startsWith(lowerQuery)) return 900
  if (lowerQuery.length > 0 && lowerPath.includes(lowerQuery)) return 700
  return subsequenceScore(lowerQuery, lowerPath)
}
