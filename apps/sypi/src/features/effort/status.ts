import type { AppStore } from "../../state/app-state.ts";

/** What the status line's model segment shows beside the model; `undefined` shows none. */
export function showEffort(app: AppStore, effort: string | undefined): void {
  app.set((state) => {
    if (state.runtime === undefined) return state;
    const { effort: _before, ...rest } = state.runtime;
    return { ...state, runtime: effort === undefined ? rest : { ...rest, effort } };
  });
}

/**
 * The model's name with its reasoning effort worded by `effort.format`, split where `{model}` ends:
 * a narrow chip cuts the head with an ellipsis and keeps the tail (the effort) whole. `undefined`
 * without a model.
 */
export function modelParts(
  runtime: { readonly model?: string; readonly effort?: string } | undefined,
  format: string,
): { readonly head: string; readonly tail: string } | undefined {
  const { model, effort } = runtime ?? {};
  if (model === undefined) return undefined;
  const at = format.indexOf("{model}");
  if (effort === undefined || format === "" || at < 0)
    return { head: modelLabel(runtime, format) ?? model, tail: "" };
  const words = (part: string): string =>
    part.replace("{effort}", effort).replace("{model}", model);
  return {
    head: words(format.slice(0, at + "{model}".length)),
    tail: words(format.slice("{model}".length + at)),
  };
}

/** The model's name with its reasoning effort worded by `effort.format`; `undefined` without a model. */
export function modelLabel(
  runtime: { readonly model?: string; readonly effort?: string } | undefined,
  format: string,
): string | undefined {
  const { model, effort } = runtime ?? {};
  return model === undefined || effort === undefined || format === ""
    ? model
    : format.replace("{model}", model).replace("{effort}", effort);
}
