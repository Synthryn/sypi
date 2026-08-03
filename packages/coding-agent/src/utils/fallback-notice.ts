/** One uniform message for a capability that continues on a reduced path. */
export function fallbackNotice(capability: string, fallback: string, remedy: string): string {
  return `fallback: ${capability} unavailable - ${fallback}; ${remedy}`;
}
