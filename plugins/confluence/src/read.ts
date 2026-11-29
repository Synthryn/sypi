import { fromAdf } from "./adf.ts";
import { ConfluenceError, type Confluence } from "./api.ts";
import { toMarkdown, type Segment } from "./markdown.ts";
import { pageId } from "./models.ts";
import { fromStorage } from "./storage.ts";

export interface PageDoc {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  readonly edited: string;
  /** The space key, or "" when it could not be read. */
  readonly space: string;
  /** What the page is about besides its words, as name and shown value. */
  readonly meta: readonly (readonly [string, string])[];
  readonly segments: readonly Segment[];
  readonly markdown: string;
  /** The host cut the response at its size cap: the end of the page is missing. */
  readonly partial: boolean;
}

/** Opens what a link or id names as a page with its body as Markdown. */
export async function loadPage(api: Confluence, ref: string): Promise<PageDoc> {
  const id = pageId(ref);
  if (!id) throw new ConfluenceError(`“${ref}” is not a Confluence page link or id.`);
  const page = await api.page(id);
  const space = page.spaceId ? await api.byId(page.spaceId) : undefined;
  const segments = page.representation === "storage" ? fromStorage(page.body) : fromAdf(page.body);
  return {
    id: page.id,
    url: page.url,
    title: page.title,
    edited: page.edited,
    space: space?.key ?? "",
    meta: [
      ...(space ? [["Space", `${space.name} (${space.key})`] as const] : []),
      ...(page.version > 0 ? [["Version", String(page.version)] as const] : []),
      ...(page.parentId ? [["Parent", page.parentId] as const] : []),
    ],
    segments,
    markdown: toMarkdown(segments),
    partial: page.truncated,
  };
}
