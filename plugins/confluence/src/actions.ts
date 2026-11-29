import { ConfluenceError, type Confluence } from "./api.ts";
import type { Configuration } from "./config.ts";
import { DRAFT_BYTES, fit } from "./panel.ts";
import { loadPage, type PageDoc } from "./read.ts";
import type { Session } from "./session.ts";
import { searchPages } from "./tools.ts";

const GONE = "That action is no longer available.";

/** `/confluence new <title>`, or the panel's New page: a draft in the package's space, if it names one. */
export function startCreate(session: Session, config: Configuration, title: string) {
  session.compose = {
    mode: "create",
    target: undefined,
    space: session.space || config.space,
    title: fit(title, 800),
    body: "",
  };
  session.notice = "";
}

/** Text the client read from the selection or clipboard joins the draft's content. */
export function addToDraft(session: Session, more: string) {
  const draft = session.compose;
  if (!draft) return;
  const next = draft.body === "" ? more : `${draft.body}\n\n${more}`;
  if (Buffer.byteLength(next) > DRAFT_BYTES)
    throw new ConfluenceError(
      `That is more than ${DRAFT_BYTES} bytes; ask the agent to split it into several confluence_write calls.`,
    );
  draft.body = next;
}

/** A field the person typed in: the search words, the draft. */
export function typed(session: Session, nodeId: string, text: string) {
  const draft = session.compose;
  if (nodeId === "q") session.query = fit(text, 400);
  else if (nodeId === "c-space" && draft) draft.space = fit(text, 100).trim();
  else if (nodeId === "c-title" && draft) draft.title = fit(text, 800);
  else if (nodeId === "c-body" && draft) {
    if (Buffer.byteLength(text) > DRAFT_BYTES) throw new ConfluenceError("That text is too long.");
    draft.body = text;
  } else throw new ConfluenceError(GONE);
}

/** Lists pages for the words typed, in the narrowed space if there is one. */
export async function runSearch(
  session: Session,
  api: Confluence,
  config: Configuration,
  words: string,
) {
  session.hits = (await searchPages(api, config, words, session.space, config.limit)).items;
  session.query = fit(words, 400);
  session.spaces = undefined;
  session.opened = undefined;
  session.notice = "";
}

/** A button that moves around the panel (search, spaces, open, page parts, drafts). */
export async function navigate(
  open: (doc: PageDoc) => void,
  session: Session,
  api: Confluence,
  config: Configuration,
  nodeId: string,
) {
  const [kind = "", at = ""] = nodeId.split(":");
  const opened = session.opened;
  if (nodeId === "search") await runSearch(session, api, config, session.query.trim());
  else if (nodeId === "spaces") {
    session.spaces = (await api.listSpaces(config.limit * 2)).items;
    session.hits = undefined;
    session.opened = undefined;
    session.notice = "";
  } else if (kind === "space") {
    const space = session.spaces?.[Number(at)];
    if (!space) throw new ConfluenceError(GONE);
    session.space = space.key;
    await runSearch(session, api, config, "");
  } else if (nodeId === "all-spaces") {
    session.space = "";
    await runSearch(session, api, config, session.query.trim());
  } else if (kind === "open") {
    const hit = session.hits?.[Number(at)];
    if (!hit) throw new ConfluenceError(GONE);
    open(await loadPage(api, hit.id));
    session.notice = "";
  } else if (nodeId === "next" || nodeId === "prev") {
    if (opened)
      opened.part = Math.max(
        0,
        Math.min(opened.parts.length - 1, opened.part + (nodeId === "next" ? 1 : -1)),
      );
  } else if (nodeId === "close") {
    session.opened = undefined;
    session.compose = undefined;
  } else if (nodeId === "append" && opened)
    session.compose = {
      mode: "append",
      target: { id: opened.doc.id, title: opened.doc.title },
      space: "",
      title: "",
      body: "",
    };
  else if (nodeId === "create-here" && opened)
    session.compose = {
      mode: "create",
      target: { id: opened.doc.id, title: opened.doc.title },
      space: opened.doc.space,
      title: "",
      body: "",
    };
  else if (nodeId === "new") startCreate(session, config, "");
  else if (nodeId === "cancel") session.compose = undefined;
  else if (kind === "client")
    // The client runs these itself; one that reaches the package means that setting is off.
    session.notice =
      "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
  else throw new ConfluenceError(GONE);
}
