import type { AppStore } from "../../state/app-state.ts";

/** What the status line's model segment shows beside the model; `undefined` shows none. */
export function showEffort(app: AppStore, effort: string | undefined): void {
  app.set((state) => {
    if (state.runtime === undefined) return state;
    const { effort: _before, ...rest } = state.runtime;
    return { ...state, runtime: effort === undefined ? rest : { ...rest, effort } };
  });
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
