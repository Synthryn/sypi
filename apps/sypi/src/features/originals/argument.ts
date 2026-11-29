import type { OriginalRef } from "../../runtime/originals.ts";

export const ORIGINALS_OPEN = "originals.open";

/** `originals.open` takes the reference as JSON: `{"submissionId": ..., "effectId": ...}`. */
export const originalArgument = (ref: OriginalRef): string => JSON.stringify(ref);
