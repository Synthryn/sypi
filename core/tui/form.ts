/**
 * jardopi-core/tui/form — the Convention-B linear flow (components tier, T-339).
 *
 * A declarative sequence of steps — `input`, `pick`, `confirm` — run one after
 * another for the one-shot flows Convention B covers (no standing state, so no
 * board). Each step renders through the tui layer: `pick`/`confirm` over
 * `pickValue`, and `input` over the Pi-native `ctx.ui.input` dialog. A form may
 * pass `height: "centered"` (T-348) to float the whole flow in a framed card
 * over the transcript instead — the picks through `pickValue`'s centered
 * variant and text inputs through a centered `Input`, since the Pi-native
 * `ctx.ui.input` dialog has no centered form. The whole flow shares **one**
 * escape rule — the recorded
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
import type { Component, SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { Input } from "@earendil-works/pi-tui";
import { mountBoard, pickValue, type BoardHeight, type BoardHost } from "./board.ts";

/**
 * A free-text step; escape aborts, `validate` re-prompts. Anchored it runs over
 * the Pi-native `ctx.ui.input` dialog; in a centered form it runs through a
 * centered `Input` (T-348).
 */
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

/** The centered input step's footer legend — the linear-flow escape idiom. */
const CENTERED_INPUT_LEGEND = "enter submit · esc cancel";

/**
 * Build a centered input step's inner component: a pi-tui `Input` whose submit
 * runs `validate` — on failure the invalid value stays editable and the reason
 * shows as a footer line, redrawn in place via the host's `requestRender` (the
 * T-349 seam), so escape stays the single way out. Escape aborts the flow. When
 * the field is empty the placeholder shows as a hint line instead of the reason.
 */
function buildInputStep(
  step: InputStep,
  done: (result: string | undefined) => void,
  host: BoardHost,
): Component {
  const input = new Input();
  input.focused = true;
  let problem: string | undefined;
  input.onSubmit = (raw: string): void => {
    const issue = step.validate?.(raw);
    if (issue === undefined) {
      done(raw);
      return;
    }
    problem = issue;
    host.requestRender();
  };
  input.onEscape = (): void => {
    done(undefined);
  };
  return {
    render: (width: number): string[] => {
      const lines = input.render(width);
      const hint =
        problem !== undefined
          ? problem
          : step.placeholder !== undefined && input.getValue() === ""
            ? step.placeholder
            : undefined;
      return hint !== undefined ? [...lines, hint] : lines;
    },
    invalidate: (): void => {
      input.invalidate();
    },
    handleInput: (data: string): void => {
      input.handleInput(data);
    },
  };
}

/** Run one input step centered in a framed card floating over the transcript (T-348). */
function runInputCentered(ctx: FormContext, step: InputStep): Promise<string | undefined> {
  return mountBoard<string | undefined>(ctx, (done, host) => buildInputStep(step, done, host), {
    height: "centered",
    title: step.title,
    legend: () => [CENTERED_INPUT_LEGEND],
  });
}

/**
 * Run one input step, re-prompting on a validation failure until it passes or
 * aborts. Anchored uses the Pi-native `ctx.ui.input` dialog (which has no
 * centered variant); `"centered"` routes to {@link runInputCentered} instead.
 */
async function runInput(
  ctx: FormContext,
  step: InputStep,
  height: BoardHeight,
): Promise<string | undefined> {
  if (height === "centered") return runInputCentered(ctx, step);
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
  height: BoardHeight,
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  return pickValue(ctx, [...step.items], listTheme, height);
}

/** Run one confirm step as a two-item pick (escape → undefined → abort). */
function runConfirm(
  ctx: FormContext,
  step: ConfirmStep,
  height: BoardHeight,
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  const yes = step.yes ?? "yes";
  const no = step.no ?? "no";
  const items: SelectItem[] = [
    { value: yes, label: yes },
    { value: no, label: no },
  ];
  return pickValue(ctx, items, listTheme, height);
}

/** Drive one step through its dialog seam, returning its value or undefined (aborted). */
function runStep(
  ctx: FormContext,
  step: FormStep,
  height: BoardHeight,
  listTheme?: SelectListTheme,
): Promise<string | undefined> {
  switch (step.kind) {
    case "input":
      return runInput(ctx, step, height);
    case "pick":
      return runPick(ctx, step, height, listTheme);
    case "confirm":
      return runConfirm(ctx, step, height, listTheme);
  }
}

/**
 * Run a linear form: step through `steps` in order, collecting each value under
 * its `key`. The moment any step is escaped the flow aborts and returns
 * `{ aborted: true }` with nothing collected; otherwise it returns the full
 * `values` map. `listTheme` is forwarded to the picks (tests pass an identity
 * theme so the list builds without an initialised theme). `height` sets where
 * the whole flow renders: `"anchored"` (default) keeps the classic Pi-native
 * text dialogs; `"centered"` floats every step in a framed card over the
 * transcript — pick/confirm through `pickValue`, and text inputs through the
 * centered `Input` (T-348).
 */
export async function runForm(
  ctx: FormContext,
  steps: readonly FormStep[],
  listTheme?: SelectListTheme,
  height: BoardHeight = "anchored",
): Promise<FormResult> {
  const values: Record<string, string> = {};
  for (const step of steps) {
    const value = await runStep(ctx, step, height, listTheme);
    if (value === undefined) return { aborted: true };
    values[step.key] = value;
  }
  return { aborted: false, values };
}
