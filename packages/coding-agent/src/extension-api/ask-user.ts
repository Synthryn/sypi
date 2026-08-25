/**
 * Ask-user surface: the interactive 1-4 question tool contract, its host
 * overlay adapter, and the validation and outcome shapes the `ask_user`
 * tool and extensions share.
 */

/** The `ask_user` tool's Typebox parameters: 1-4 structured questions. */
export { askUserParameters } from "../core/tools/ask-user.ts";
/** Parameter shape derived from the ask_user schema. */
export type { AskUserParams } from "../core/tools/ask-user.ts";
/** One selectable option inside a question. */
export type { AskOption } from "../core/tools/ask-user.ts";
/** One structured question: header, text, 2-4 options, multi-select flag. */
export type { AskQuestion } from "../core/tools/ask-user.ts";
/** Result of one ask overlay run: cancelled, or answers and notes by question. */
export type { AskOutcome } from "../core/tools/ask-user.ts";
/** What the host recorded for one ask: presentation, answers, annotations. */
export type { AskDetails } from "../core/tools/ask-user.ts";
/** Normalize raw ask_user params into the shared AskQuestion shape. */
export { normalizeAskQuestion } from "../core/tools/ask-user.ts";
/** Validate 1-4 questions; returns a failure message when invalid. */
export { validateAsk } from "../core/tools/ask-user.ts";
/** Bind a host overlay to the package transaction boundary for one ask. */
export { createAskUserToolAdapter } from "../core/tools/ask-user.ts";
/** Tool adapter and overlay option contracts. */
export type {
  AskUserToolAdapter,
  AskUserToolAdapterOptions,
  AskUserToolOptions,
} from "../core/tools/ask-user.ts";
/** Build the model-facing `ask_user` tool definition. */
export { createAskUserToolDefinition } from "../core/tools/ask-user.ts";
