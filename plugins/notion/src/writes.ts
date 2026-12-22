import { NotionError, type Notion } from "./api.ts";
import { batches, blockCount, richText, toBlocks } from "./blocks.ts";
import type { Configuration } from "./config.ts";
import { databaseTitle, pageTitle, record, type Json } from "./models.ts";
import { str, type Args } from "./tools.ts";
import { clipLine, plural } from "@synthryn/sypi/sdk/host";

/** A change the user must approve before anything is sent. */
export interface Staged {
  readonly action: string;
  readonly target: string;
  readonly preview: string;
  /** The HTTP methods the change needs a consented destination for. */
  readonly methods: readonly ("POST" | "PATCH")[];
  /** Sends exactly what the preview shows; returns what happened, in words. */
  readonly run: (api: Notion) => Promise<string>;
}
export const WRITES = ["notion_append", "notion_create"];
/** The most blocks one proposal may add. */
const MAX_BLOCKS = 300;
/** The Markdown one proposal holds, in bytes: the whole of it fits the approval card. */
export const MAX_MARKDOWN = 8000;

function content(markdown: string | undefined): { blocks: Json[]; count: number } {
  if (Buffer.byteLength(markdown ?? "") > MAX_MARKDOWN)
    throw new NotionError(
      `That is more than ${MAX_MARKDOWN} bytes of Markdown; one proposal holds at most that, so the card can show all of it. Split it.`,
    );
  const blocks = toBlocks(markdown ?? "");
  const count = blockCount(blocks);
  if (count > MAX_BLOCKS)
    throw new NotionError(`That is ${count} blocks; one proposal holds at most ${MAX_BLOCKS}.`);
  return { blocks, count };
}
const previewOf = (head: string[], markdown: string, count: number) =>
  [...head, `${plural(count, "block")}:`, "", markdown].join("\n");

export async function describeAppend(api: Notion, ref: string, markdown: string): Promise<Staged> {
  if (markdown.trim() === "") throw new NotionError("markdown is required");
  const found = await api.resolve(ref, "page");
  if (found.kind !== "page")
    throw new NotionError("Append goes to a page; to add a row, create a page under the database.");
  const title = pageTitle(found.doc);
  const { blocks, count } = content(markdown);
  const sets = batches(blocks);
  return {
    action: "Append to page",
    target: `${title} (${found.id})`,
    preview: previewOf([`Page: ${title}`], markdown, count),
    methods: ["PATCH"],
    run: async (client) => {
      let done = 0;
      for (const set of sets) {
        try {
          await client.append(found.id, set);
        } catch (error) {
          if (done === 0) throw error;
          throw new NotionError(
            `${done} of ${sets.length} parts were added before this failed: ${error instanceof Error ? error.message : String(error)}`,
            "unknown",
          );
        }
        done++;
      }
      return `appended ${plural(count, "block")} to “${clipLine(title, 80)}”`;
    },
  };
}

export async function describeCreate(
  api: Notion,
  config: Configuration,
  ref: string | undefined,
  kind: string | undefined,
  title: string,
  markdown: string | undefined,
): Promise<Staged> {
  if (title.trim() === "") throw new NotionError("title is required");
  const where = ref || config.parent;
  if (!where)
    throw new NotionError(
      "Name the parent page or database (parent), or set the package setting “parent”.",
    );
  if (kind !== undefined && kind !== "page" && kind !== "database")
    throw new NotionError("parentType is page or database");
  const found = await api.resolve(where, kind === "database" ? "database" : "page");
  const parentTitle = found.kind === "page" ? pageTitle(found.doc) : databaseTitle(found.doc);
  let titleProperty = "title";
  if (found.kind === "database") {
    const entry = Object.entries(record(found.doc["properties"])).find(
      ([, prop]) => record(prop)["type"] === "title",
    );
    titleProperty = entry?.[0] ?? "Name";
  }
  const { blocks, count } = content(markdown);
  const sets = batches(blocks);
  const parent: Json = found.kind === "page" ? { page_id: found.id } : { database_id: found.id };
  const properties: Json = { [titleProperty]: { title: richText(title.trim()) } };
  return {
    action: found.kind === "page" ? "Create page" : "Create database row",
    target: `${parentTitle} (${found.id})`,
    preview: previewOf([`Title: ${title.trim()}`, `Under: ${parentTitle}`], markdown ?? "", count),
    methods: sets.length > 1 ? ["POST", "PATCH"] : ["POST"],
    run: async (client) => {
      const made = await client.createPage(parent, properties, sets[0] ?? []);
      let done = 1;
      for (const set of sets.slice(1)) {
        try {
          await client.append(made.id, set);
        } catch (error) {
          throw new NotionError(
            `The page was created (${made.url}) but only ${done} of ${sets.length} parts of its content were added: ${error instanceof Error ? error.message : String(error)}`,
            "unknown",
          );
        }
        done++;
      }
      return `created “${clipLine(title.trim(), 80)}”${made.url ? ` ${made.url}` : ""}`;
    },
  };
}

export function describeWrite(
  tool: string,
  args: Args,
  api: Notion,
  config: Configuration,
): Promise<Staged> {
  switch (tool) {
    case "notion_append":
      return describeAppend(api, str(args, "id") ?? "", str(args, "markdown") ?? "");
    case "notion_create":
      return describeCreate(
        api,
        config,
        str(args, "parent"),
        str(args, "parentType"),
        str(args, "title") ?? "",
        str(args, "markdown"),
      );
    default:
      throw new NotionError(`Unknown tool ${tool}`);
  }
}
