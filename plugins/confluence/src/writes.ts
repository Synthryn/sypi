import { ConfluenceError, type Confluence, type RawPage } from "./api.ts";
import type { Configuration } from "./config.ts";
import { pageId, SPACE_KEY } from "./models.ts";
import { toStorage } from "./toStorage.ts";
import { str, type Args } from "./tools.ts";
import { clipLine } from "@synthryn/sypi/sdk/host";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  /** The exact Markdown, headed by where it goes. */
  readonly preview: string;
  /** The HTTP methods the change needs a consented destination for. */
  readonly methods: readonly ("POST" | "PUT")[];
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Confluence) => Promise<string>;
}
export const WRITES = ["confluence_write"];
/** The Markdown one proposal holds, in bytes: the whole of it fits the approval card. */
export const MAX_MARKDOWN = 6000;
/** The host caps a request body at 16 KiB; what a page body leaves for the rest of the request. */
const MAX_BODY = 15000;

function content(markdown: string | undefined): { markdown: string; storage: string } {
  const body = (markdown ?? "").replaceAll("\r\n", "\n").trim();
  if (Buffer.byteLength(body) > MAX_MARKDOWN)
    throw new ConfluenceError(
      `That is more than ${MAX_MARKDOWN} bytes of Markdown; one proposal holds at most that. Split it.`,
    );
  return { markdown: body, storage: toStorage(body) };
}
const sized = (storage: string) => Buffer.byteLength(JSON.stringify(storage)) <= MAX_BODY;
const preview = (head: string[], markdown: string) => [...head, "", markdown].join("\n");

async function spaceLabel(api: Confluence, spaceId: string): Promise<string> {
  const space = spaceId ? await api.byId(spaceId) : undefined;
  return space ? `${space.name} (${space.key})` : spaceId;
}

/** The page whose body is safe to rewrite: read whole, in storage format. */
function whole(page: RawPage): RawPage {
  if (page.truncated)
    throw new ConfluenceError(
      `“${page.title}” is too large to read in full through the API connection, so it cannot be appended to without risking its end; raise the connection's response limit or edit it in Confluence.`,
    );
  if (page.representation !== "storage")
    throw new ConfluenceError(
      `“${page.title}” came back in a format this package cannot append to.`,
    );
  return page;
}
const joined = (page: RawPage, storage: string): string => {
  const next = `${page.body}${storage}`;
  if (!sized(next))
    throw new ConfluenceError(
      `“${page.title}” plus this text is more than one API request holds (about 15 KB); append to a shorter page or edit it in Confluence.`,
    );
  return next;
};

/** Adds the Markdown after the last block of a page. */
export async function describeAppend(
  api: Confluence,
  ref: string,
  markdown: string,
): Promise<Staged> {
  if (markdown.trim() === "") throw new ConfluenceError("markdown is required");
  const id = pageId(ref);
  if (!id) throw new ConfluenceError(`“${ref}” is not a Confluence page link or id.`);
  const { markdown: body, storage } = content(markdown);
  const page = whole(await api.page(id));
  joined(page, storage);
  const where = await spaceLabel(api, page.spaceId);
  return {
    action: "Append to page",
    target: `${page.title} (${page.id})`,
    preview: preview(
      [`Space: ${where}`, `Page: ${page.title}`, "Added at the end of the page:"],
      body,
    ),
    methods: ["PUT"],
    run: async (client) => {
      // The page may have changed since the preview: the end of its current version is the one extended.
      const latest = whole(await client.page(id));
      await client.updatePage(latest, joined(latest, storage), "Appended with SyPi");
      return `appended to “${clipLine(latest.title, 80)}” (version ${latest.version + 1})`;
    },
  };
}

/** A new page in a space (the call's, else the package's), under a parent page when one is named. */
export async function describeCreate(
  api: Confluence,
  config: Configuration,
  spaceKey: string | undefined,
  parent: string | undefined,
  title: string,
  markdown: string | undefined,
): Promise<Staged> {
  const name = title.trim();
  if (name === "") throw new ConfluenceError("title is required");
  if (name.length > 255) throw new ConfluenceError("A title is at most 255 characters.");
  const { markdown: body, storage } = content(markdown);
  if (!sized(storage))
    throw new ConfluenceError(
      "That page is more than one API request holds (about 15 KB); split it.",
    );
  let parentPage: RawPage | undefined;
  if (parent) {
    const id = pageId(parent);
    if (!id) throw new ConfluenceError(`“${parent}” is not a Confluence page link or id.`);
    parentPage = await api.page(id);
  }
  let spaceId = parentPage?.spaceId ?? "";
  const key = (spaceKey || config.space).trim();
  if (!parentPage || key !== "") {
    if (key === "")
      throw new ConfluenceError(
        "Name the space (space), or a parent page, or set the package setting “space”.",
      );
    if (!SPACE_KEY.test(key)) throw new ConfluenceError(`“${key}” is not a space key such as ENG.`);
    const found = await api.byKey(key);
    if (!found) throw new ConfluenceError(`No space “${key}” is visible to this account.`);
    if (parentPage && parentPage.spaceId !== found.id)
      throw new ConfluenceError(`The parent page is not in space ${key}.`);
    spaceId = found.id;
  }
  const where = await spaceLabel(api, spaceId);
  return {
    action: parentPage ? "Create child page" : "Create page",
    target: `${where}${parentPage ? ` › ${parentPage.title}` : ""}`,
    preview: preview(
      [
        `Space: ${where}`,
        `Parent: ${parentPage ? `${parentPage.title} (${parentPage.id})` : "none (the space's top level)"}`,
        `Title: ${name}`,
      ],
      body,
    ),
    methods: ["POST"],
    run: async (client) => {
      const made = await client.createPage(spaceId, parentPage?.id, name, storage);
      return `created “${clipLine(name, 80)}”${made.url ? ` ${made.url}` : ""}`;
    },
  };
}

export function describeWrite(args: Args, api: Confluence, config: Configuration): Promise<Staged> {
  const mode = str(args, "mode");
  if (mode === "append")
    return describeAppend(api, str(args, "id") ?? "", str(args, "markdown") ?? "");
  if (mode === "create")
    return describeCreate(
      api,
      config,
      str(args, "space"),
      str(args, "parent"),
      str(args, "title") ?? "",
      str(args, "markdown"),
    );
  throw new ConfluenceError("mode is append or create");
}
