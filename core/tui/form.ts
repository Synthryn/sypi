/**
 * jardopi-core/tui/form — the Convention-B linear flow: a declarative
 * sequence of `input`/`pick`/`confirm` steps. Escape anywhere aborts the
 * entire flow; `height: "centered"` floats it in a framed card.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, SelectItem, SelectListTheme } from "@earendil-works/pi-tui";
import { Input } from "@earendil-works/pi-tui";
import { mountBoard, pickValue, type BoardHeight, type BoardHost } from "./board.ts";

/**
 * A free-text step; escape aborts, `validate` re-prompts. Anchored it runs over
 * the Pi-native `ctx.ui.input` dialog; in a centered form it runs through a
 * centered `Input`.
 */
export interface InputStep {
  readonly kind: "input";
  /** Key the entered value lands under in the result. */
  readonly key: string;
  readonly title: string;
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
  readonly items: readonly SelectItem[];
}

/** A yes/no step rendered as a two-item pick; escape aborts. */
export interface ConfirmStep {
  readonly kind: "confirm";
  /** Key the answer (`yes` value) lands under in the result. */
  readonly key: string;
  readonly title: string;
  /** Affirmative label + value (default `"yes"`). */
  readonly yes?: string;
  /** Negative label + value (default `"no"`). */
  readonly no?: string;
}

export type FormStep = InputStep | PickStep | ConfirmStep;

/** The flow outcome: aborted (nothing committed) or the collected values. */
export type FormResult =
  | { readonly aborted: true }
  | { readonly aborted: false; readonly values: Record<string, string> };

/** The `ctx` slice a form needs: `ui.input` for text, `ui` for the anchored picks. */
export type FormContext = Pick<ExtensionContext, "ui">;

const CENTERED_INPUT_LEGEND = "enter submit · q/esc cancel";

/**
 * Build a centered input step's inner component: submit runs `validate`; on
 * failure the value stays editable and the reason shows as a footer line.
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
 * Run a linear form: step through `steps` in order, collecting each value
 * under its `key`. The moment any step is escaped, the flow aborts with
 * nothing collected; `height` sets `"anchored"` (default) vs `"centered"`.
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
