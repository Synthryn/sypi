// Setting descriptions are about 250 KB that no frame needs. The client build swaps each one for a
// token and writes the wording to `setting-texts.json` (scripts/setting-texts.mjs), read here on
// first use. Unbuilt source carries the words themselves.
import { readFileSync } from "node:fs";

let texts: Readonly<Record<string, string>> | undefined;

export function settingText(raw: string): string {
  if (!raw.includes("\u0000")) return raw;
  texts ??= JSON.parse(
    readFileSync(new URL("./setting-texts.json", import.meta.url), "utf8"),
  ) as Record<string, string>;
  // oxlint-disable-next-line no-control-regex -- NUL delimits a token: no wording contains it
  return raw.replaceAll(/\u0000(\w+)\u0000/gu, (_, key: string) => texts?.[key] ?? "");
}
