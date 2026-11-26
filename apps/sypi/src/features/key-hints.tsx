import type { ReactElement } from "react";
import { useEnvironment } from "../theme/context.tsx";

/** A hint line as `[key, meaning]` pairs: entries split on two spaces, the first word is the key. */
export function parseHints(hints: string): readonly (readonly [string, string])[] {
  return hints
    .split(/\s{2,}/u)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const [key = "", ...rest] = entry.split(" ");
      return [key, rest.join(" ")] as const;
    });
}

/** Rows the hints take in a line `width` cells wide: each entry is its keycap, its meaning and the gap after it. */
export function hintRows(hints: string, width: number): number {
  let rows = 1;
  let used = 0;
  for (const [key, meaning] of parseHints(hints)) {
    // Keycap padding (2), a space before the meaning, and the gap to the next entry (3).
    const size = key.length + 2 + (meaning === "" ? 0 : meaning.length + 1) + 3;
    if (used > 0 && used + size > width) {
      rows++;
      used = 0;
    }
    used += size;
  }
  return rows;
}

/** Key hints as small keycap chips followed by what they do; wraps instead of overflowing. */
export function KeyHints({
  hints,
  align = "",
}: {
  readonly hints: string;
  /** Extra classes for the row, e.g. `justify-center`. */
  readonly align?: string;
}): ReactElement {
  const { theme } = useEnvironment();
  return (
    <div className={`flex flex-row flex-wrap gap-x-3 ${align} ${theme.typography.chrome}`}>
      {parseHints(hints).map(([key, meaning]) => (
        <div key={`${key} ${meaning}`} className="flex flex-row gap-1">
          <span className={`px-1 bg-raised text-ink ${theme.radius.control}`}>{key}</span>
          {meaning !== "" && <span className="text-subtle">{meaning}</span>}
        </div>
      ))}
    </div>
  );
}
