import type { SypiConfig } from "../../config/schema.ts";

// Apart from `model.ts`: the headless runtime ranks model names and must not load SyTUI with it.
/** Lower is better; `undefined` when `query` does not match `name`. */
export function matchRank(
  name: string,
  query: string,
  mode: SypiConfig["composer"]["completionMatch"],
): number | undefined {
  const lower = name.toLowerCase();
  if (lower === query) return 0;
  if (query === "" || lower.startsWith(query)) return 1;
  if (mode === "prefix") return undefined;
  const at = lower.indexOf(query);
  if (at >= 0) return 2 + at;
  let cursor = -1;
  let span = 0;
  for (const letter of query) {
    const next = lower.indexOf(letter, cursor + 1);
    if (next < 0) return undefined;
    span += cursor < 0 ? 0 : next - cursor - 1;
    cursor = next;
  }
  return 100 + span;
}
