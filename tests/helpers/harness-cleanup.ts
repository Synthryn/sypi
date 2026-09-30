export const activeHarnesses: Array<{ readonly home: string; cleanup(): void }> = [];

export function cleanupActiveHarnesses(): void {
  while (activeHarnesses.length > 0) activeHarnesses.pop()?.cleanup();
}
