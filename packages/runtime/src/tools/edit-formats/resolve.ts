import { type EditFormat, applyEdit } from "./index.ts";

export type ResolvedEdit =
  | { readonly status: "resolved"; readonly text: string }
  | { readonly status: "stale"; readonly revision: string }
  | { readonly status: "rejected"; readonly reason: string };

/** The full text a model's change produces against the file as it is now, or why it cannot. */
export function resolveEdit(input: {
  readonly format: EditFormat;
  readonly current: Buffer;
  readonly currentRevision: string;
  readonly expectedRevision: string;
  readonly payload: string;
}): ResolvedEdit {
  if (input.currentRevision !== input.expectedRevision) {
    return { status: "stale", revision: input.currentRevision };
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(input.current);
  } catch {
    return { status: "rejected", reason: "the file is not UTF-8 text" };
  }
  const outcome = applyEdit(input.format, text, input.payload);
  if (!outcome.ok) return { status: "rejected", reason: outcome.reason };
  if (outcome.text === text) return { status: "rejected", reason: "the edit changes nothing" };
  return { status: "resolved", text: outcome.text };
}
