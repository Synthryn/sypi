/** What a rejected runtime request shows the person. */
export const refusalReason = (error: unknown): string =>
  error instanceof Error ? error.message : "the runtime refused the request";
