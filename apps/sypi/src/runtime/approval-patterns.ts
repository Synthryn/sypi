import { shellWord } from "../../../../packages/runtime/src/commands/command-summary.ts";
import type {
  ApprovalOffers,
  SelectorOffer,
} from "../../../../packages/runtime/src/service/grants.ts";
import type { ApprovalPattern } from "../state/entities.ts";

type CommandSelector = Extract<SelectorOffer["selector"], { family: "command" }>;

const place = (cwd: unknown): string => {
  const path =
    typeof cwd === "object" && cwd !== null && "path" in cwd ? String(cwd.path) : String(cwd);
  return path === "." ? "the workspace folder" : `the folder ${path}`;
};

/** One argument of a positions grant: a fixed word, the few it may be, or the glob that may vary. */
export function position(argument: unknown): string {
  if (typeof argument !== "object" || argument === null) return shellWord(String(argument));
  if ("value" in argument) return shellWord(String(argument.value));
  if ("values" in argument && Array.isArray(argument.values))
    return `<${argument.values.map((value) => shellWord(String(value))).join("|")}>`;
  const pattern = "pattern" in argument ? argument.pattern : undefined;
  return typeof pattern === "object" && pattern !== null && "path" in pattern
    ? `<${String(pattern.path)}>`
    : "<any>";
}

/** The exact words for what a grant would cover, from the selector the runtime offered. */
function describeSelector(selector: CommandSelector): string {
  const where = place(selector.cwd);
  const program = shellWord(selector.executable);
  if (selector.mode === "program-in-folder") {
    return `${program} with any arguments, in ${where}`;
  }
  const line = [program, ...selector.argv.map(position)].join(" ");
  return selector.mode === "positions"
    ? `${line} (the <...> positions may be any path matching it), in ${where}`
    : `${line}, in ${where}`;
}

/** The workspace-scoped command offers, each with the id the client names it by (stable for one target). */
export function commandPatterns(
  displayed: Pick<ApprovalOffers, "offers">,
): readonly { readonly pattern: ApprovalPattern; readonly offer: SelectorOffer }[] {
  const seen = new Map<string, number>();
  const found: { pattern: ApprovalPattern; offer: SelectorOffer }[] = [];
  for (const offer of displayed.offers) {
    const { selector } = offer;
    if (offer.scope.kind !== "workspace" || selector.family !== "command") continue;
    const count = seen.get(selector.mode) ?? 0;
    seen.set(selector.mode, count + 1);
    found.push({
      offer,
      pattern: {
        id: `${selector.mode}:${count}`,
        mode: selector.mode,
        scope: describeSelector(selector),
        risk: offer.risk,
        highRisk: offer.highRisk,
      },
    });
  }
  return found;
}

/** What the dock learns from a command approval's offers: the ways to allow it for good, or why none. */
export interface CommandOffered {
  readonly patterns: readonly ApprovalPattern[];
  readonly unavailable?: string;
}

export const noOffers: CommandOffered = { patterns: [] };

export const commandOffered = (displayed: ApprovalOffers): CommandOffered => ({
  patterns: commandPatterns(displayed).map((item) => item.pattern),
  ...(displayed.persistentUnavailableReason === null
    ? {}
    : { unavailable: displayed.persistentUnavailableReason }),
});
