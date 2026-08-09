import type { Api, Model, TextVerbosity } from "@synthryn/sypi-ai";

/** Add a configured OpenAI Responses text preference without explicit undefined. */
export function withTextVerbosity(
  model: Model<Api>,
  textVerbosity: TextVerbosity | undefined,
): Model<Api> {
  return textVerbosity === undefined ? model : { ...model, textVerbosity };
}
