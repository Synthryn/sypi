import type { Context } from "./context.ts";

/**
 * The model tools. `checkpoint` and `rewind` shape later requests (see `Context`); `new_context`
 * hands the note to the host, which asks the person before starting the session.
 */
export async function runTool(
  id: string,
  input: unknown,
  sessionId: string,
  context: Context,
  handoff: (note: string) => Promise<unknown>,
): Promise<{ message: string }> {
  const field = id === "context-checkpoint" ? "goal" : id === "context-rewind" ? "report" : "note";
  const value = (input as Record<string, unknown> | null)?.[field];
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} is required.`);
  if (id === "context-checkpoint") return { message: context.checkpoint(sessionId, value.trim()) };
  if (id === "context-rewind") return { message: context.rewind(sessionId, value.trim()) };
  const result = (await handoff(value.trim())) as { status?: unknown } | null;
  return {
    message:
      result?.status === "requested"
        ? "A new session starts from your note once this run ends."
        : "No screen could start the new session; carry on here.",
  };
}
