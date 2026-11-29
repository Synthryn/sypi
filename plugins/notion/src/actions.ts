import { NotionError, type Notion } from "./api.ts";
import type { Configuration } from "./config.ts";
import { DRAFT_BYTES, fit } from "./panel.ts";
import { load, readDatabase, type Doc } from "./read.ts";
import type { Session } from "./session.ts";

const GONE = "That action is no longer available.";

/** `/notion new <title>`, or the panel's New page: a draft under the `parent` setting. */
export function startCreate(session: Session, config: Configuration, title: string) {
  if (!config.parent)
    throw new NotionError(
      "Open a page or database and press New subpage, or set the package setting “parent”.",
    );
  session.compose = { mode: "create", target: undefined, title: fit(title, 400), body: "" };
  session.notice = "";
}

/** Text the client read from the selection or clipboard joins the draft's content. */
export function addToDraft(session: Session, more: string) {
  const draft = session.compose;
  if (!draft) return;
  const next = draft.body === "" ? more : `${draft.body}\n\n${more}`;
  if (Buffer.byteLength(next) > DRAFT_BYTES)
    throw new NotionError(
      `That is more than ${DRAFT_BYTES} bytes; ask the agent to write it with notion_append or notion_create instead.`,
    );
  draft.body = next;
}

/** A field the person typed in: the search words, the draft, the database filter. */
export function typed(session: Session, nodeId: string, text: string) {
  const draft = session.compose;
  const opened = session.opened;
  if (nodeId === "q") session.query = fit(text, 400);
  else if (nodeId === "c-title" && draft) draft.title = fit(text, 400);
  else if (nodeId === "c-body" && draft) {
    if (Buffer.byteLength(text) > DRAFT_BYTES) throw new NotionError("That text is too long.");
    draft.body = text;
  } else if (nodeId === "db-prop" && opened?.kind === "database") opened.property = fit(text, 400);
  else if (nodeId === "db-value" && opened?.kind === "database") opened.value = fit(text, 400);
  else throw new NotionError(GONE);
}

/** A button that moves around the panel (search, open, page parts, drafts, the database filter). */
export async function navigate(
  open: (doc: Doc) => void,
  session: Session,
  api: Notion,
  config: Configuration,
  nodeId: string,
) {
  const [kind = "", at = ""] = nodeId.split(":");
  const opened = session.opened;
  if (nodeId === "search") {
    session.hits = (await api.search(session.query.trim(), undefined, config.limit)).items;
    session.opened = undefined;
    session.notice = "";
  } else if (kind === "open" || kind === "row") {
    const id =
      kind === "open"
        ? session.hits?.[Number(at)]?.id
        : opened?.kind === "database"
          ? opened.doc.rows[Number(at)]?.id
          : undefined;
    if (!id) throw new NotionError(GONE);
    open(await load(api, config, id));
    session.notice = "";
  } else if (nodeId === "next" || nodeId === "prev") {
    if (opened?.kind === "page")
      opened.part = Math.max(
        0,
        Math.min(opened.parts.length - 1, opened.part + (nodeId === "next" ? 1 : -1)),
      );
  } else if (nodeId === "close") {
    session.opened = undefined;
    session.compose = undefined;
  } else if (nodeId === "append" && opened?.kind === "page")
    session.compose = {
      mode: "append",
      target: { id: opened.doc.id, title: opened.doc.title },
      title: "",
      body: "",
    };
  else if (nodeId === "create-here" && opened)
    session.compose = {
      mode: "create",
      target: { id: opened.doc.id, title: opened.doc.title },
      title: "",
      body: "",
    };
  else if (nodeId === "new") startCreate(session, config, "");
  else if (nodeId === "cancel") session.compose = undefined;
  else if (nodeId === "db-apply" || nodeId === "db-clear") {
    if (opened?.kind !== "database") throw new NotionError(GONE);
    const narrow =
      nodeId === "db-clear"
        ? undefined
        : { property: opened.property.trim(), op: "auto" as const, value: opened.value };
    if (nodeId === "db-apply" && !narrow?.property)
      throw new NotionError("Type the property to filter by.");
    const found = await api.resolve(opened.doc.id, "database");
    const doc = await readDatabase(api, found.doc, narrow, config.limit);
    const [property, value] = [opened.property, opened.value];
    open(doc);
    if (nodeId === "db-apply" && session.opened?.kind === "database")
      Object.assign(session.opened, { property, value });
    session.notice = "";
  } else if (kind === "client")
    // The client runs these itself; one that reaches the package means that setting is off.
    session.notice =
      "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
  else throw new NotionError(GONE);
}
