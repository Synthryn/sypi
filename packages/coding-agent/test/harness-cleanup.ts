// Keep setup independent of the harness's product imports and test mocks.
export const activeHarnesses: Array<{ readonly home: string; cleanup(): void }> = [];

/** Cleans every harness left active by a test, newest first. */
export function cleanupActiveHarnesses(): void {
  while (activeHarnesses.length > 0) activeHarnesses.pop()?.cleanup();
}
