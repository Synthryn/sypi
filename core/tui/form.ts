/**
 * jardopi-core/tui/form — the Convention-B linear flow (components tier, T-339).
 *
 * A declarative sequence of steps — `input`, `pick`, `confirm` — run one after
 * another for the one-shot flows Convention B covers (no standing state, so no
 * board). Every step is driven through Pi's own dialog seams: `input` over
 * `ctx.ui.input`, `pick`/`confirm` over the tui layer's `pickValue`
 * (`mountBoard`). The whole flow shares **one** escape rule — the recorded
 * tasks-create decision: **escape anywhere aborts the entire flow**, not just
 * the current step. A cancelled step (its seam resolves `undefined`) ends the
 * run with `{ aborted: true }` and nothing is committed; only when every step
 * resolves a value does the flow return the collected `values`.
 *
 * An `input` step may carry a `validate` that rejects a value with a plain
 * message; the step re-prompts (the message appended to its title, doctrine
 * `<title> — <what to fix>`) until the value passes or the user escapes — so
 * escape stays the single way out.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { pickValue } from "./board.ts";

/** A free-text step over `ctx.ui.input`; escape aborts, `validate` re-prompts. */
export interface InputStep {
  readonly kind: "input";
  /** Key the entered value lands under in the result. */
  readonly key: string;
  /** Prompt title. */
  readonly title: string;
  /** Optional placeholder shown in the empty field. */
  readonly placeholder?: string;
  /** Reject a value with a plain message; the step re-prompts until it passes. */
  readonly validate?: (value: string) => string | undefined;
}

/** A single-choice step over `pickValue`; escape aborts, the chosen value is stored. */
export interface PickStep {
  readonly kind: "pick";
  /** Key the chosen value lands under in the result. */
  readonly key: string;
  /** Prompt title (unused by the anchored list, kept for parity + non-TUI seams). */
  readonly title: string;
  /** The options to choose from. */
  readonly items: readonly SelectItem[];
}

/** A yes/no step rendered as a two-item pick; escape aborts. */
export interface ConfirmStep {
  readonly kind: "confirm";
  /** Key the answer (`yes` value) lands under in the result. */
  readonly key: string;
  /** Prompt title. */
  readonly title: string;
  /** Affirmative label + value (default `"yes"`). */
  readonly yes?: string;
  /** Negative label + value (default `"no"`). */
  readonly no?: string;
}

/** One declarative form step. */
export type FormStep = InputStep | PickStep | ConfirmStep;

/** The flow outcome: aborted (nothing committed) or the collected values. */
export type FormResult =
  | { readonly aborted: true }
  | { readonly aborted: false; readonly values: Record<string, string> };

/** The `ctx` slice a form needs: `ui.input` for text, `ui` for the anchored picks. */
export type FormContext = Pick<ExtensionContext, "ui">;

/** Run one input step, re-prompting on a validation failure until it passes or aborts. */
async function runInput(ctx: FormContext, step: InputStep): Promise<string | undefined> {
  let title = step.title;
  for (;;) {
    const raw =
      step.placeholder === undefined
        ? await ctx.ui.input(title)
        : await ctx.ui.input(title, step.placeholder);
    if (raw === undefined) return undefined; // escape aborts the whole flow
    const problem = step.validate?.(raw);
    if (problem === undefined) return raw;
    title = `${step.title} — ${problem}`;
  }
}

/** Run one pick step, resolving the chosen value (escape → undefined → abort). */
function runPick(
  ctx: FormContext,
  step: PickStep,
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  return pickValue(ctx, [...step.items], listTheme);
}

/** Run one confirm step as a two-item pick (escape → undefined → abort). */
function runConfirm(
  ctx: FormContext,
  step: ConfirmStep,
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  const yes = step.yes ?? "yes";
  const no = step.no ?? "no";
  const items: SelectItem[] = [
    { value: yes, label: yes },
    { value: no, label: no },
  ];
  return pickValue(ctx, items, listTheme);
}

/** Drive one step through its dialog seam, returning its value or undefined (aborted). */
function runStep(
  ctx: FormContext,
  step: FormStep,
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  switch (step.kind) {
    case "input":
      return runInput(ctx, step);
    case "pick":
      return runPick(ctx, step, listTheme);
    case "confirm":
      return runConfirm(ctx, step, listTheme);
  }
}

/**
 * Run a linear form: step through `steps` in order, collecting each value under
 * its `key`. The moment any step is escaped the flow aborts and returns
 * `{ aborted: true }` with nothing collected; otherwise it returns the full
 * `values` map. `listTheme` is forwarded to the anchored picks (tests pass an
 * identity theme so the list builds without an initialised theme).
 */
export async function runForm(
  ctx: FormContext,
  steps: readonly FormStep[],
  listTheme?: SelectListTheme,
): Promise<FormResult> {
  const values: Record<string, string> = {};
  for (const step of steps) {
    const value = await runStep(ctx, step, listTheme);
    if (value === undefined) return { aborted: true };
    values[step.key] = value;
  }
  return { aborted: false, values };
}
