type Call = (method: string, params: unknown) => Promise<unknown>;

/**
 * Wraps a host request function and remembers which occurrences ran an effect (or may have: a
 * deadline leaves the outcome unknown). A failure of any other occurrence happened before an
 * effect, so it is reported with `effects: "none"`.
 */
export function trackEffects<R extends (...args: never[]) => Promise<unknown>>(request: R) {
  const touched = new Set<string>();
  const call = request as unknown as Call;
  const tracked = async (method: string, params: { occurrenceId: string }) => {
    if (method !== "host.effect.execute") return call(method, params);
    try {
      const result = (await call(method, params)) as { status: string; effects: string };
      if (result.status === "completed" || result.effects !== "none")
        touched.add(params.occurrenceId);
      return result;
    } catch (error) {
      if (String(error).includes("deadline")) touched.add(params.occurrenceId);
      throw error;
    }
  };
  return {
    request: tracked as unknown as R,
    effects: (occurrenceId = ""): "none" | "unknown" =>
      touched.has(occurrenceId) ? "unknown" : "none",
    finish: (occurrenceId = "") => void touched.delete(occurrenceId),
  };
}
