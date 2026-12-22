import { plural } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Context } from "./context.ts";
import {
  cloneUrl,
  downloadPath,
  LIST_PATH,
  MIN_QUERY,
  parseListings,
  parsePackage,
  searchPath,
  type Browse,
} from "./market.ts";
import { marketGet, type Effect } from "./market-host.ts";
import { previewOf } from "./market-cards.ts";

const HEADINGS = {
  popular: "Popular",
  trending: "Trending",
} as const;

/** Fills the marketplace list for the current tab and query; one request, nothing is installed. */
async function browse(effect: Effect, context: Context, config: Configuration) {
  const query = context.market.query.trim();
  const mode = context.mode;
  const kind: Browse = mode === "market" ? "popular" : (mode as Browse);
  const searching = mode === "market" && query.length >= MIN_QUERY;
  const body = await marketGet(effect, config, searching ? searchPath(query) : LIST_PATH[kind]);
  // A newer keystroke or tab already asked for something else: this answer is stale.
  if (context.mode !== mode || context.market.query.trim() !== query) return;
  const found = parseListings(body);
  context.market.listings = found.slice(0, config.resultsShown);
  context.market.heading = searching
    ? `${plural(found.length, "result")} for "${query}"`
    : HEADINGS[kind];
  closeDetail(context);
}

/** `browse` where a failure becomes the status line and the earlier list stays. */
export async function refresh(effect: Effect, context: Context, config: Configuration) {
  try {
    await browse(effect, context, config);
  } catch (error) {
    context.status = error instanceof Error ? error.message : String(error);
  }
}

/** Back to the list: what it shows, or the hint while the query is too short to search. */
export function closeDetail(context: Context) {
  delete context.market.detail;
  const query = context.market.query.trim();
  context.status =
    context.mode === "market" && query.length > 0 && query.length < MIN_QUERY
      ? `Type at least ${MIN_QUERY} characters to search.`
      : `${context.market.heading}. Nothing is installed until you review and confirm.`;
}

/** Opens one result: its facts, and its SKILL.md when the index can send the package within the host's size limit. */
export async function openDetail(
  effect: Effect,
  context: Context,
  config: Configuration,
  index: number,
) {
  const listing = context.market.listings[index];
  if (!listing) throw new Error("That result is no longer available");
  let preview = "";
  let note = "";
  if (cloneUrl(config.repositoryBase, listing.source) !== undefined) {
    try {
      const found = parsePackage(
        await marketGet(effect, config, downloadPath(listing.source, listing.skillId)),
      );
      if (found) preview = previewOf(found.skill);
      else note = "The index has no SKILL.md preview; the review after install shows it.";
    } catch {
      note = "No preview from the index (too large or unavailable); the review shows SKILL.md.";
    }
  }
  context.market.detail = { listing, preview, note };
  context.status = `Details of ${listing.name}. Nothing is installed until you review and confirm.`;
}
