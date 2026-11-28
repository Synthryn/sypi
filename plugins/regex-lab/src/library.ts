import type { Configuration, LibraryEntry } from "./config.ts";

const BUILTIN: readonly LibraryEntry[] = [
  {
    name: "Email address",
    pattern: String.raw`[\w.+-]+@[\w-]+(?:\.[\w-]+)+`,
    flags: "g",
    description: "A simple address such as ada@example.com",
  },
  {
    name: "Web address",
    pattern: String.raw`https?:\/\/[^\s/$.?#][^\s]*`,
    flags: "gi",
    description: "http and https links",
  },
  {
    name: "IPv4 address",
    pattern: String.raw`\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b`,
    flags: "g",
    description: "Four numbers from 0 to 255",
  },
  {
    name: "ISO date",
    pattern: String.raw`(?<year>\d{4})-(?<month>0[1-9]|1[0-2])-(?<day>0[1-9]|[12]\d|3[01])`,
    flags: "g",
    description: "2026-11-28 with named groups",
  },
  {
    name: "Time of day",
    pattern: String.raw`\b([01]\d|2[0-3]):([0-5]\d)\b`,
    flags: "g",
    description: "HH:MM on a 24 hour clock",
  },
  {
    name: "Hex colour",
    pattern: String.raw`#(?:[0-9a-f]{3}){1,2}\b`,
    flags: "gi",
    description: "#fff or #1a2b3c",
  },
  {
    name: "UUID",
    pattern: String.raw`\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b`,
    flags: "gi",
    description: "A version-agnostic UUID",
  },
  {
    name: "Semantic version",
    pattern: String.raw`\bv?(\d+)\.(\d+)\.(\d+)(?:-[\w.]+)?(?:\+[\w.]+)?\b`,
    flags: "g",
    description: "1.2.3 with optional pre-release and build parts",
  },
  {
    name: "Number",
    pattern: String.raw`-?\d+(?:\.\d+)?`,
    flags: "g",
    description: "An integer or a decimal number",
  },
  {
    name: "Quoted string",
    pattern: String.raw`"(?:[^"\\]|\\.)*"`,
    flags: "g",
    description: "A double-quoted string with escapes",
  },
  {
    name: "Markdown link",
    pattern: String.raw`\[([^\]]+)\]\(([^)]+)\)`,
    flags: "g",
    description: "[text](address) with both parts captured",
  },
  {
    name: "TODO comment",
    pattern: String.raw`(?:\/\/|#)\s*(TODO|FIXME)\b:?\s*(.*)`,
    flags: "g",
    description: "A // or # comment that starts with TODO or FIXME",
  },
  {
    name: "Trailing whitespace",
    pattern: String.raw`[ \t]+$`,
    flags: "gm",
    description: "Spaces and tabs at the end of a line",
  },
  {
    name: "Blank line",
    pattern: String.raw`^[ \t]*\n`,
    flags: "gm",
    description: "A line with nothing on it",
  },
];

/** The patterns the panel offers: the built-in ones when allowed, then your own. */
export const libraryOf = (config: Configuration): readonly LibraryEntry[] => [
  ...(config.builtinLibrary ? BUILTIN : []),
  ...config.library,
];
