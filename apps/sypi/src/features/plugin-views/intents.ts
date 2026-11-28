import type { ActionRegistry } from "../../actions/registry.ts";
import type { PluginViewsConfig } from "../../config/domains/plugin-views.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";

const PREFIX = "client:";
/** The editor pane action; it takes the path as its argument. */
const EDIT_ACTION = "panes.nvim.open";
/** The image attach action; it takes the picture's absolute path as its argument. */
const ATTACH_ACTION = "images.attach";
const FOCUS_ACTION = "composer.focus";
const TOAST_ACTION = "toast.show";

export type Intent = {
  readonly verb: "insert" | "copy" | "edit" | "toast" | "attach";
  readonly text: string;
};

/**
 * A package button whose id reads `client:<verb>:<text>` asks for something only the client can do,
 * and only of this fixed kind: put text in the unsent message (`insert`), copy it (`copy`), open
 * a file in the editor pane (`edit`), show it as a toast (`toast`) or attach the picture at an
 * absolute path to the unsent message (`attach`). It never reaches the package and never sends anything.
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
      verb !== "attach")
  )
    return undefined;
  return { verb, text };
}

/** Does what the intent asks and returns the line to show for it. */
export async function runIntent(
  intent: Intent,
  deps: {
    readonly client: ClientStore;
    readonly actions: ActionRegistry;
    readonly copy: (text: string) => void;
    readonly labels: PluginViewsConfig;
  },
): Promise<string> {
  const { client, actions, copy, labels } = deps;
  if (intent.verb === "copy") {
    copy(intent.text);
    return labels.copiedText;
  }
  if (intent.verb === "toast") {
    const result = await actions.run(TOAST_ACTION, intent.text);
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
  client.setDraft(sessionId, `${draft}${gap}${intent.text} `);
  // Typing carries on where the text was put.
  if (actions.get(FOCUS_ACTION) !== undefined) void actions.run(FOCUS_ACTION);
  return labels.insertedText;
}
