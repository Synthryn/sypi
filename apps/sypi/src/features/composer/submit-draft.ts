import type { ActionCatalog } from "../../actions/catalog.ts";
import type { ActionRegistry, ActionResult } from "../../actions/registry.ts";
import type { SypiConfig } from "../../config/schema.ts";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore, EditTarget } from "../../state/client-store.ts";
import { selectDraft } from "../../state/selectors.ts";
import { fill } from "../../text/template.ts";
import type { ImageIntake } from "../images/intake.ts";
import { MESSAGE_RESEND } from "../prompt-history/ids.ts";
import { bareExit } from "./bare-exit.ts";
import { expandPastes, parseSlash, resolveSlash, type SessionMemory } from "./model.ts";
import { shellCommand, type ShellLine } from "./providers.ts";
import { invokeSkills, namesSkill } from "./skill-invoke.ts";
import type { ComposerSources } from "./sources.ts";
import { enterVimStart } from "./preset-keys.ts";
import { shownSession } from "./use-submit.ts";
import { CONNECTING_SESSION, holdMessage } from "../../runtime/pending.ts";
import { holdUnsent, type Unanswered } from "../../runtime/unsent.ts";

/** Action id the composer sends a message with; the runtime adapter registers the real handler. */
export const COMPOSER_SEND = "session.send";

/** What one Enter in the composer reads and acts on. */
export interface SubmitDeps {
  readonly client: ClientStore;
  /** The session the rendering composer belongs to. */
  readonly sessionId: string;
  readonly editing: EditTarget | undefined;
  readonly remembered: SessionMemory;
  readonly intake: ImageIntake | undefined;
  readonly app: SypiConfig;
  readonly appStore: AppStore;
  readonly actions: ActionRegistry;
  readonly catalog: ActionCatalog;
  readonly sources: ComposerSources;
  readonly workspace: string;
  readonly cursor: { current: number };
  readonly setDraft: (value: string, target?: string) => void;
  readonly setNotice: (notice: string | undefined, fix?: string) => void;
  readonly runShell: (line: ShellLine) => Promise<ActionResult>;
}

/** Keeps a message that waits behind the one being sent; a command that waits is not one. */
export function holdWaiting(
  draft: string,
  deps: Pick<SubmitDeps, "client" | "remembered" | "app">,
): Unanswered | undefined {
  const { client, remembered, app } = deps;
  const { slashEnabled, slashPrefix } = app.composer;
  const isCommand =
    shellCommand(draft, app.composer) !== undefined ||
    (slashEnabled && parseSlash(draft, slashPrefix) !== undefined);
  return isCommand
    ? undefined
    : holdUnsent(client, expandPastes(draft, remembered.pastes), { shown: draft });
}

/**
 * Sends a message, a shell line, a skill or a slash command: the `taken` text Enter removed from the
 * composer, or the composer's own when nothing was taken. True when it was refused and the taken
 * text belongs back in the composer; a command is done with its text either way.
 */
export async function submitDraft(deps: SubmitDeps, taken?: string): Promise<boolean> {
  const { client, sessionId, editing, remembered, intake, app, actions, catalog } = deps;
  const { sources, workspace, cursor, setDraft, setNotice, runShell } = deps;
  const config = app.composer;
  // The store, not this render's closure: under load a key or click can run before the render
  // that shows the latest text, and a stale draft would send nothing.
  const id = shownSession(client, sessionId);
  const sent = taken ?? selectDraft(client.get(), id);
  const typed = expandPastes(sent, remembered.pastes).trimEnd();
  // Images alone are a prompt too: the runtime needs some text to send them with.
  const withImages = typed.trim() === "" && (intake?.drafts.get()[id]?.length ?? 0) > 0;
  const text = withImages ? app.images.emptyPrompt : typed;
  if (text.trim() === "" && editing !== undefined) {
    setNotice(app.promptHistory.editEmpty);
    return false;
  }
  if (text.trim() === "") {
    // Enter on an empty composer is how a stopped run is continued; the send action decides.
    await actions.run(COMPOSER_SEND);
    return false;
  }
  let exitRefused = false;
  const refuseExit = (reason: string): void => {
    exitRefused = true;
    setNotice(reason);
  };
  if (
    editing === undefined &&
    (await bareExit({ text, config, client, sessionId: id, actions, refuse: refuseExit }))
  )
    return exitRefused;
  // An edited message is sent as typed: it is not a command.
  const shell = editing === undefined ? shellCommand(text, config) : undefined;
  const invoked =
    shell === undefined && editing === undefined && namesSkill(text, config)
      ? await invokeSkills(text, config, (...args) => sources.skills(...args), workspace)
      : undefined;
  if (invoked?.ok === false) {
    setNotice(invoked.reason);
    return editing === undefined;
  }
  const slash =
    config.slashEnabled && editing === undefined && invoked === undefined
      ? parseSlash(text, config.slashPrefix)
      : undefined;
  const command = await resolveSlash(slash?.name, catalog, actions, app.actions);
  // A word no action answers to is an unknown command: tell the user;
  // a name holding `/` is a path ("/usr/bin/node is missing"), a message.
  if (slash !== undefined && command === undefined && !slash.name.includes("/")) {
    if (taken === undefined) setDraft("", id);
    setNotice(fill(app.slashCommands.unknownNotice, { command: config.slashPrefix + slash.name }));
    return false;
  }
  // A message sent while the runtime starts shows in the transcript and waits there.
  const held =
    command === undefined &&
    shell === undefined &&
    editing === undefined &&
    id === CONNECTING_SESSION;
  // A taken message stays in the stand-in: the screen leaves it for the session that has it.
  const withdraw = held ? holdMessage(client, text) : undefined;
  const unanswered =
    command === undefined && shell === undefined
      ? holdUnsent(client, typed, {
          shown: sent,
          pictures: (intake?.drafts.get()[id]?.length ?? 0) > 0,
        })
      : undefined;
  const refuse = (reason: string | undefined, fix?: string): boolean => {
    withdraw?.();
    unanswered?.back();
    setNotice(reason, fix);
    // Words typed since keep the composer to themselves; the refused message waits in the history.
    if (
      held &&
      config.historySize > 0 &&
      selectDraft(client.get(), shownSession(client, sessionId)) !== ""
    ) {
      remembered.history = [...remembered.history, text].slice(-config.historySize);
      return false;
    }
    return command === undefined && editing === undefined;
  };
  let said: string | undefined;
  try {
    const run = () => {
      if (shell !== undefined) return runShell(shell);
      if (command !== undefined)
        return actions.run(command.id, slash?.argument === "" ? undefined : slash?.argument);
      const send = editing === undefined ? COMPOSER_SEND : MESSAGE_RESEND;
      return actions.run(send, invoked?.text ?? text);
    };
    const result = await (unanswered === undefined ? run() : unanswered.send(run));
    if (!result.ok) return refuse(result.noted === true ? undefined : result.reason, result.fix);
    unanswered?.done();
    said = result.message;
    if (invoked?.ok === true) {
      sources.skillsUsed?.(deps.appStore.get().runtime?.profile ?? "Default", invoked.used);
    }
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
  if (config.historySize > 0 && remembered.history.at(-1) !== text) {
    remembered.history = [...remembered.history, text].slice(-config.historySize);
  }
  remembered.position = undefined;
  // Only this text's chips are spent: one waiting its turn, or in the composer, still needs its own.
  remembered.pastes = remembered.pastes.filter((paste) => !sent.includes(paste.token));
  enterVimStart(deps.appStore, app);
  if (said !== undefined) setNotice(said);
  if (command !== undefined) {
    // A command that put new text in the composer (a prompt template, say) gets the caret after it.
    cursor.current = selectDraft(client.get(), shownSession(client, sessionId)).length;
  } else if (taken === undefined) {
    // Sent text leaves the session it was sent from, even if another one is shown by now.
    const from = selectDraft(client.get(), id) === sent ? id : shownSession(client, sessionId);
    if (selectDraft(client.get(), from) === sent) setDraft("", from);
  }
  return false;
}
