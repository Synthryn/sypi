/** Why a `--print` run was not `ok`, as its `--json` result names it. */
export type FailureCode =
  | "auth"
  | "rate_limit"
  | "approval"
  | "max_time"
  | "max_cost"
  | "schema"
  | "refused"
  | "lost"
  | "provider";

/** The kind of a failure only its words name: what the runtime or the provider said. */
export function codeOfError(error: string): FailureCode | undefined {
  if (/HTTP 40[13]|provider rejected|\bsign(?:ed)? in|no profile with a provider/iu.test(error))
    return "auth";
  if (error === "the runtime stopped") return "lost";
  if (error.startsWith("the run passed --max-time")) return "max_time";
  if (/^cost \$\S+ reached --max-cost/u.test(error)) return "max_cost";
  if (/HTTP 429|rate.?limit/iu.test(error)) return "rate_limit";
  return error.startsWith("the model's turn failed") ? "provider" : undefined;
}

/** Sign-in (3), approval (4) and limits (5) have their own exit status; every other failure is 1. */
export function exitStatusOf(code: FailureCode | undefined): number {
  if (code === "auth") return 3;
  if (code === "approval") return 4;
  return code === "max_time" || code === "max_cost" || code === "rate_limit" ? 5 : 1;
}

/** Why a message was not taken, in words a script can act on: it cannot type `/login`. */
export function headlessReason(sent: { readonly reason: string; readonly fix?: string }): string {
  return sent.fix === "provider.login"
    ? "no provider is connected; sign in with `sypi --login`, or choose a model with --model"
    : sent.reason;
}
