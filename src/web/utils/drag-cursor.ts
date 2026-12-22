export type BodyCursorSnapshot = { cursor: string; userSelect: string }

export function lockBodyCursor(cursor: string): BodyCursorSnapshot {
  const snapshot: BodyCursorSnapshot = {
    cursor: document.body.style.cursor,
    userSelect: document.body.style.userSelect,
  }
  document.body.style.cursor = cursor
  document.body.style.userSelect = 'none'
  return snapshot
}

export function restoreBodyCursor(snapshot: BodyCursorSnapshot): void {
  document.body.style.cursor = snapshot.cursor
  document.body.style.userSelect = snapshot.userSelect
}
