import type { CommandIconId } from "../../theme/icons/command-icons.ts";

/** Provider id prefix (`openai-codex` is OpenAI's too) -> the icon that stands for it. */
const PREFIXES: readonly (readonly [string, CommandIconId])[] = [
  ["anthropic", "providerAnthropic"],
  ["openai", "providerOpenai"],
  ["google", "providerGoogle"],
  ["gemini", "providerGoogle"],
  ["xai", "providerXai"],
  ["mistral", "providerMistral"],
  ["deepseek", "providerDeepseek"],
  ["openrouter", "providerOpenrouter"],
  ["ollama", "providerLocal"],
  ["lmstudio", "providerLocal"],
  ["llama", "providerLocal"],
];

/** The icon id of a provider (the part of a model id before its first slash); `provider` for one without its own. */
export function providerIconId(provider: string | undefined): CommandIconId {
  const id = provider?.toLowerCase() ?? "";
  return PREFIXES.find(([prefix]) => id.startsWith(prefix))?.[1] ?? "provider";
}
