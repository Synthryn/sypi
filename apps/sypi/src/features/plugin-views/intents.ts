import type { ActionRegistry } from "../../actions/registry.ts";
import type { PluginViewsConfig } from "../../config/domains/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { COMMAND_NAME } from "../../../../../packages/protocol/src/plugin-contribution-guards.ts";
import { parseOpenableUrl } from "../../../../../packages/protocol/src/open-url.ts";
import type { ClipboardText, Copy } from "../tool-cards/copy.ts";
import { displayNameOf, pluginNames } from "../tool-cards/plugin-names.ts";
import { commandActionId } from "./commands.ts";
import { openLink } from "../context-menu/open.ts";
import { remoteTerminal } from "../plugin-url/remote.ts";
import { withOrigin } from "../toasts/parse.ts";
import { payloadRef } from "./payloads.ts";
import { fill } from "../../text/template.ts";

const PREFIX = "client:";
/** The editor pane action; it takes the path as its argument. */
const EDIT_ACTION = "panes.nvim.open";
/** The image attach action; it takes the picture's absolute path as its argument. */
const ATTACH_ACTION = "images.attach";
const FOCUS_ACTION = "composer.focus";
const TOAST_ACTION = "toast.show";
/** The `/cd` action; it takes the directory and keeps its own confirmation and running-turn checks. */
const CD_ACTION = "workspace.cd";
/**
 * The guided setup action `client:connect:<what>` opens: an HTTP API by default, a Git host API for
 * `git`. `<what>` may be followed by an address and a name (`api https://x.example/api x`) the HTTP form opens with.
 */
const CONNECT_ACTIONS: Readonly<Record<string, string>> = {
  api: "http-setup.open",
  git: "forge-setup.open-api",
};

export type Intent = {
  readonly verb:
    | "insert"
    | "copy"
    | "edit"
    | "toast"
    | "attach"
    | "clipboard"
    | "selection"
    | "open"
    | "connect"
    | "cd"
    | "run";
  readonly text: string;
  readonly nodeId: string;
};

/**
 * A package button whose id reads `client:<verb>:<text>` asks for something only the client can do,
 * and only of this fixed kind: put text in the unsent message (`insert`), copy it (`copy`), open
 * a file in the editor pane (`edit`), show it as a toast (`toast`) or attach the picture at an
 * absolute path to the unsent message (`attach`). `open` opens an https address (http on loopback)
 * in the browser once the person agreed to its origin for that package (a second press); over SSH it
 * copies the address instead. The text of `insert` and `copy` may name a long
 * text the view holds (`payload:<id>`, see payloads.ts). `clipboard` and `selection` hand the
 * clipboard's or the selection's text to the package's own command named after the verb, once the
 * person agrees. Nothing here reaches the package as a press or sends anything.
 */
export function parseIntent(nodeId: string): Intent | undefined {
  if (!nodeId.startsWith(PREFIX)) return undefined;
  const rest = nodeId.slice(PREFIX.length);
  const colon = rest.indexOf(":");
  const verb = rest.slice(0, colon);
  const text = rest.slice(colon + 1);
  if (
    colon < 0 ||
    text === "" ||
    (verb !== "insert" &&
      verb !== "copy" &&
      verb !== "edit" &&
      verb !== "toast" &&
      verb !== "attach" &&
      verb !== "clipboard" &&
      verb !== "selection" &&
      verb !== "open" &&
      verb !== "connect" &&
      verb !== "cd" &&
      verb !== "run")
  )
    return undefined;
  return { verb, text, nodeId };
}

/** Does what the intent asks and returns the line to show for it. */
export async function runIntent(
  intent: Intent,
  deps: {
    readonly client: ClientStore;
    readonly actions: ActionRegistry;
    readonly copy: Copy;
    readonly labels: PluginViewsConfig;
    readonly packageId: string;
    /** The long texts the view holds, by id. */
    readonly payloads: ReadonlyMap<string, string>;
    readonly readText: (target: "clipboard" | "primary") => Promise<ClipboardText>;
    /** The button waiting for a second press as consent; shared by the buttons of one view. */
    readonly pending: { current: string | undefined };
    /** Test seams: the system opener and the remote-terminal check. */
    readonly open?: (url: string) => Promise<void>;
    readonly remote?: () => boolean;
  },
): Promise<string> {
  const { client, actions, copy, labels } = deps;
  const shared = intent.verb === "clipboard" || intent.verb === "selection";
  if (!(shared || intent.verb === "open") || deps.pending.current !== intent.nodeId)
    deps.pending.current = undefined;
  if (shared) return shareText(intent, deps);
  if (intent.verb === "connect") {
    const [what = "", ...hint] = intent.text.split(" ");
    const action = CONNECT_ACTIONS[what] ?? CONNECT_ACTIONS["api"] ?? "";
    if (actions.get(action) === undefined) return labels.intentRefusedText;
    const result = await actions.run(action, hint.length === 0 ? undefined : hint.join(" "));
    return result.ok ? "" : result.reason;
  }
  if (intent.verb === "cd") {
    if (actions.get(CD_ACTION) === undefined) return labels.intentRefusedText;
    const result = await actions.run(CD_ACTION, intent.text);
    return result.ok ? "" : result.reason;
  }
  if (intent.verb === "open") return openAddress(intent, deps);
  if (intent.verb === "run") {
    const [command = "", ...rest] = intent.text.split(" ");
    const action = commandActionId(deps.packageId, command);
    // A dotted name would address another package's command (`acme` + `tools.x` is `acme.tools`' `x`).
    if (!COMMAND_NAME.test(command) || actions.get(action) === undefined)
      return labels.intentRefusedText;
    const result = await actions.run(action, rest.join(" "));
    return result.ok ? "" : result.reason;
  }
  const ref =
    intent.verb === "insert" || intent.verb === "copy" ? payloadRef(intent.text) : undefined;
  const held = ref === undefined ? undefined : deps.payloads.get(ref);
  if (ref !== undefined && held === undefined) return labels.intentRefusedText;
  const text = held ?? intent.text;
  if (intent.verb === "copy") {
    return (await copied(copy, text)) ? labels.copiedText : "";
  }
  if (intent.verb === "toast") {
    const result = await actions.run(TOAST_ACTION, withOrigin(intent.text, deps.packageId));
    return result.ok ? "" : result.reason;
  }
  if (intent.verb === "edit") {
    if (actions.get(EDIT_ACTION) === undefined) return labels.intentRefusedText;
    const result = await actions.run(EDIT_ACTION, intent.text);
    return result.ok ? labels.openedText : result.reason;
  }
  if (intent.verb === "attach") {
    if (actions.get(ATTACH_ACTION) === undefined) return labels.intentRefusedText;
    const result = await actions.run(ATTACH_ACTION, intent.text);
    return result.ok ? labels.attachedText : result.reason;
  }
  const sessionId = client.get().activeSessionId;
  if (sessionId === undefined) return labels.intentRefusedText;
  const draft = selectDraft(client.get(), sessionId);
  const gap = draft === "" || /\s$/u.test(draft) ? "" : " ";
  client.setDraft(sessionId, `${draft}${gap}${text} `);
  // Typing carries on where the text was put.
  if (actions.get(FOCUS_ACTION) !== undefined) void actions.run(FOCUS_ACTION);
  return labels.insertedText;
}

/** Copies, and says whether it is sure to have worked; the toast every copy shows names the rest. */
const copied = (copy: Copy, text: string): Promise<boolean> =>
  new Promise((resolve) => copy(text, ({ kind }) => resolve(kind === "copied")));

/** Origins the person agreed to open for a package, until the client closes. */
const agreedOrigins = new Set<string>();

/** Opens the address in the browser, or copies it over SSH, after the person agreed to its origin. */
async function openAddress(intent: Intent, deps: Parameters<typeof runIntent>[1]): Promise<string> {
  const { labels, copy } = deps;
  const url = parseOpenableUrl(intent.text);
  if (url === undefined) return labels.intentRefusedText;
  const agreement = `${deps.packageId}\u0000${url.origin}`;
  if (!agreedOrigins.has(agreement) && deps.pending.current !== intent.nodeId) {
    deps.pending.current = intent.nodeId;
    return fill(labels.openAskText, {
      package: displayNameOf(pluginNames.get(), deps.packageId),
      origin: url.origin,
    });
  }
  deps.pending.current = undefined;
  agreedOrigins.add(agreement);
  if (!(deps.remote?.() ?? remoteTerminal())) {
    try {
      await (deps.open ?? openLink)(url.href);
      return fill(labels.openStartedText, { origin: url.origin });
    } catch {
      // No opener on this machine: the address is shown and copied below.
    }
  }
  const sure = await copied(copy, url.href);
  return fill(sure ? labels.openCopiedText : labels.openAddressText, { url: url.href });
}

/** Reads the clipboard or the selection once the person agreed, and runs the package's command with its text. */
async function shareText(intent: Intent, deps: Parameters<typeof runIntent>[1]): Promise<string> {
  const { labels, actions } = deps;
  const clipboard = intent.verb === "clipboard";
  const mode = clipboard ? labels.clipboardRead : labels.selectionRead;
  const name = displayNameOf(pluginNames.get(), deps.packageId);
  const action = commandActionId(deps.packageId, intent.text);
  if (mode === "never" || !COMMAND_NAME.test(intent.text) || actions.get(action) === undefined)
    return labels.clipboardRefusedText;
  if (mode === "ask" && deps.pending.current !== intent.nodeId) {
    deps.pending.current = intent.nodeId;
    return fill(clipboard ? labels.clipboardAskText : labels.selectionAskText, {
      package: name,
    });
  }
  deps.pending.current = undefined;
  const read = await deps.readText(clipboard ? "clipboard" : "primary");
  const fail = (reason: string) => fill(labels.clipboardFailedText, { reason });
  if (!read.ok) return fail(read.reason);
  if (read.text === "") return fail("it is empty");
  if (Buffer.byteLength(read.text) > labels.maxPayloadBytes)
    return fail(`it is longer than ${labels.maxPayloadBytes} bytes`);
  const result = await actions.run(action, read.text);
  return result.ok ? fill(labels.clipboardSentText, { package: name }) : result.reason;
}
