import type { Language } from "./config.ts";

/** One import as written: where it points, before it is matched to a file. */
export type Ref =
  | { readonly kind: "ts"; readonly spec: string }
  | {
      readonly kind: "py";
      readonly dots: number;
      readonly module: string;
      readonly names: string[];
    }
  | { readonly kind: "go"; readonly spec: string }
  | { readonly kind: "mod"; readonly name: string }
  | { readonly kind: "use"; readonly path: string[] };

// shortcut: comments are cut by pattern, not parsed, so an import-looking string is read as one.
const TS = [
  /\b(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\s+from\s+)?["']([^"'\n]+)["']/gu,
  /\brequire\s*\(\s*["']([^"'\n]+)["']\s*\)/gu,
  /\bimport\s*\(\s*["']([^"'\n]+)["']\s*\)/gu,
];

function typescript(text: string): Ref[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/^[ \t]*\/\/.*$/gmu, "");
  const specs = new Set<string>();
  for (const re of TS) for (const found of code.matchAll(re)) specs.add(found[1] ?? "");
  return [...specs].map((spec) => ({ kind: "ts", spec }));
}

const PY_IMPORT = /^[ \t]*import[ \t]+([^\n#]+)/gmu;
const PY_FROM = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n]*)/gmu;

function python(text: string): Ref[] {
  const refs: Ref[] = [];
  for (const found of text.matchAll(PY_IMPORT))
    for (const part of (found[1] ?? "").split(","))
      if (/^\s*[\w.]+/u.test(part))
        refs.push({
          kind: "py",
          dots: 0,
          module: (part.trim().split(/\s+/u)[0] ?? "").replace(/\.+$/u, ""),
          names: [],
        });
  for (const found of text.matchAll(PY_FROM)) {
    const names = (found[3] ?? "")
      .replace(/#[^\n]*/gu, "")
      .replace(/[()]/gu, "")
      .split(",")
      .map((name) => name.trim().split(/\s+/u)[0] ?? "")
      .filter((name) => /^\w+$/u.test(name));
    refs.push({ kind: "py", dots: (found[1] ?? "").length, module: found[2] ?? "", names });
  }
  return refs;
}

function golang(text: string): Ref[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  const specs = new Set<string>();
  for (const found of code.matchAll(/^[ \t]*import[ \t]+(?:[\w.]+[ \t]+)?"([^"\n]+)"/gmu))
    specs.add(found[1] ?? "");
  for (const block of code.matchAll(/^[ \t]*import[ \t]*\(([\s\S]*?)\)/gmu))
    for (const found of (block[1] ?? "").matchAll(/"([^"\n]+)"/gu)) specs.add(found[1] ?? "");
  return [...specs].map((spec) => ({ kind: "go", spec }));
}

/** `a::{b, c::d}` as the paths `a::b` and `a::c::d`. */
function expand(use: string): string[][] {
  const open = use.indexOf("{");
  if (open < 0) return [use.split("::").filter(Boolean)];
  const head = use.slice(0, open).split("::").filter(Boolean);
  const close = use.lastIndexOf("}");
  const items: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let at = open + 1; at < close; at += 1) {
    const char = use.charAt(at);
    if (char === "{") depth += 1;
    else if (char === "}") depth -= 1;
    else if (char === "," && depth === 0) {
      items.push(use.slice(start, at));
      start = at + 1;
    }
  }
  items.push(use.slice(start, close));
  return items.filter(Boolean).flatMap((item) => expand(item).map((tail) => [...head, ...tail]));
}

function rust(text: string): Ref[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/\/\/[^\n]*/gu, "");
  const refs: Ref[] = [];
  for (const found of code.matchAll(/^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?mod[ \t]+(\w+)[ \t]*;/gmu))
    refs.push({ kind: "mod", name: found[1] ?? "" });
  for (const found of code.matchAll(/\buse\s+([^;]+);/gu)) {
    const use = (found[1] ?? "").replace(/\s+as\s+\w+/gu, "").replace(/\s+/gu, "");
    if (!/^(?:crate|super|self)(?:::|$)/u.test(use)) continue;
    for (const path of expand(use)) refs.push({ kind: "use", path });
  }
  return refs;
}

const PARSERS: Readonly<Record<Language, (text: string) => Ref[]>> = {
  ts: typescript,
  py: python,
  go: golang,
  rs: rust,
};

/** The imports a source file declares, read without running anything. */
export const parse = (language: Language, text: string): Ref[] => PARSERS[language](text);
