export function tapHaptic(): void {
  try {
    navigator.vibrate?.(10)
  } catch {
    /* desktop */
  }
}
