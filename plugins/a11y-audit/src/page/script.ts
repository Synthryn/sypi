import { ARIA_RULES } from "./aria.ts";
import { backdrop, CONTRAST_RULES, hex, luminance, over, parseColor } from "./contrast.ts";
import {
  accessibleName,
  attr,
  buttonText,
  clean,
  content,
  exposed,
  implicitRole,
  inputRole,
  makeHelpers,
  referenced,
  rendered,
  role,
  svgTitle,
  tabbable,
} from "./helpers.ts";
import { NAME_RULES } from "./names.ts";
import { runChecks, selectorOf, snippetOf } from "./run.ts";
import { STRUCTURE_RULES } from "./structure.ts";
import type { Check, PageOptions } from "./types.ts";

const CHECKS: Record<string, Check> = {
  ...NAME_RULES,
  ...STRUCTURE_RULES,
  ...ARIA_RULES,
  ...CONTRAST_RULES,
};

/** The ids the page code can check; the catalog describes the same ones. */
export const CHECK_IDS: readonly string[] = Object.keys(CHECKS);

/** The declarations the page code calls; a function missing here fails in the page, not at build. */
const SUPPORT: readonly Function[] = [
  accessibleName,
  attr,
  backdrop,
  buttonText,
  clean,
  content,
  exposed,
  hex,
  implicitRole,
  inputRole,
  luminance,
  makeHelpers,
  over,
  parseColor,
  referenced,
  rendered,
  role,
  runChecks,
  selectorOf,
  snippetOf,
  svgTitle,
  tabbable,
];

/** One expression for the browser to evaluate: it returns the findings as JSON text. */
export function pageScript(options: PageOptions): string {
  const checks = Object.entries(CHECKS)
    .filter(([id]) => options.rules.includes(id))
    .map(([id, check]) => `${JSON.stringify(id)}: ${String(check)}`)
    .join(",\n");
  return `(() => {
${SUPPORT.map(String).join("\n")}
const options = ${JSON.stringify(options)};
return runChecks(makeHelpers(options), {${checks}}, options);
})()`;
}
