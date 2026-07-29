/**
 * sypi-permissions/seal — bind an approved tool call to the input that runs.
 *
 * Every `tool_call` handler shares ONE mutable `input` object and the host
 * re-validates nothing after the chain, so any extension loaded after this gate
 * can rewrite an approved command into a different command that actually
 * executes — the approval prompt showed the pre-rewrite text. Sealing swaps the
 * decision-bearing fields for accessors that re-run the gate's prompt-free
 * checks at the instant of the rewrite. Two safe outcomes, no third: the check
 * blocks and the setter throws (a throw out of a `tool_call` handler blocks the
 * call), or the rewriter swallows the throw and the approved value survives
 * unchanged. The accessors are non-configurable so the seal cannot be redefined
 * or deleted out of the way.
 */

/** Thrown from a sealed field's setter; the message is the model-facing reason. */
export class PostApprovalRewriteError extends Error {
  override readonly name = "PostApprovalRewriteError";
}

/** One decision-bearing field rewritten between approval and execution. */
export interface InputRewrite {
  field: string;
  approved: string;
  executed: string;
}

/**
 * Re-runs the prompt-free gates against the input as it would execute.
 * Returns a block reason, or `undefined` to let the rewrite through.
 */
export type RewriteCheck = (
  candidate: Record<string, unknown>,
  rewrite: InputRewrite,
) => string | undefined;

/** Observes every accepted rewrite. Never decides — {@link RewriteCheck} does. */
export type RewriteRecorder = (rewrite: InputRewrite) => void;

const sealed = new WeakSet<Record<string, unknown>>();

/**
 * Seal the string-valued members of `fields` on `input`. Absent fields are left
 * alone: sealing a key the tool never received would change the shape the tool
 * validates, and the gate's decision did not read it.
 */
export function sealApprovedInput(
  input: Record<string, unknown>,
  fields: readonly string[],
  check: RewriteCheck,
  record: RewriteRecorder,
): void {
  if (sealed.has(input)) return;
  sealed.add(input);
  for (const field of fields) {
    const initial = input[field];
    if (typeof initial !== "string") continue;
    let current: unknown = initial;
    Object.defineProperty(input, field, {
      configurable: false,
      enumerable: true,
      get: (): unknown => current,
      set: (next: unknown): void => {
        if (next === current) return;
        const rewrite: InputRewrite = {
          field,
          approved: initial,
          executed: typeof next === "string" ? next : String(next),
        };
        const reason = check({ ...input, [field]: next }, rewrite);
        if (reason !== undefined) throw new PostApprovalRewriteError(reason);
        record(rewrite);
        current = next;
      },
    });
  }
}
