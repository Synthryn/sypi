import type { ReactAdapterError } from "./index.ts";

export function composeMountFailure(
  primary: ReactAdapterError,
  cleanup: ReactAdapterError | null,
): ReactAdapterError {
  if (cleanup === null) return primary;
  return Object.freeze({
    ...primary,
    received: Object.freeze([...primary.received, `cleanup:${cleanup.code}`]),
    remedy: `${primary.remedy}; cleanup also failed: ${cleanup.remedy}`,
  });
}
