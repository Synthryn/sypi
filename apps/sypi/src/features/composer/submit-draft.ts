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
  readonly setNotice: (notice: string | undefined) => void;
  readonly runShell: (line: ShellLine) => Promise<ActionResult>;
}

/** Sends the composer's text as a message, a shell line, a skill or a slash command. */
export async function submitDraft(deps: SubmitDeps): Promise<void> {
  const { client, sessionId, editing, remembered, intake, app, actions, catalog } = deps;
  const { sources, workspace, cursor, setDraft, setNotice, runShell } = deps;
  const config = app.composer;
  // The store, not this render's closure: under load a key or click can run before the render
  // that shows the latest text, and a stale draft would send nothing.
  const id = shownSession(client, sessionId);
  const sent = selectDraft(client.get(), id);
  const typed = expandPastes(sent, remembered.pastes).trimEnd();
  // Images alone are a prompt too: the runtime needs some text to send them with.
  const withImages = typed.trim() === "" && (intake?.drafts.get()[id]?.length ?? 0) > 0;
  const text = withImages ? app.images.emptyPrompt : typed;
  if (text.trim() === "" && editing !== undefined) {
    setNotice(app.promptHistory.editEmpty);
    return;
  }
  if (text.trim() === "") {
    // Enter on an empty composer is how a stopped run is continued; the send action decides.
    await actions.run(COMPOSER_SEND);
    return;
  }
  if (
    editing === undefined &&
    (await bareExit({ text, config, client, sessionId: id, actions, refuse: setNotice }))
  )
    return;
  // An edited message is sent as typed: it is not a command.
  const shell = editing === undefined ? shellCommand(text, config) : undefined;
  const invoked =
    shell === undefined && editing === undefined && namesSkill(text, config)
      ? await invokeSkills(text, config, (...args) => sources.skills(...args), workspace)
      : undefined;
  if (invoked?.ok === false) return setNotice(invoked.reason);
  const slash =
    config.slashEnabled && editing === undefined && invoked === undefined
      ? parseSlash(text, config.slashPrefix)
      : undefined;
  const command = await resolveSlash(slash?.name, catalog, actions, app.actions);
  // A word no action answers to is a typo; a name holding `/` is a path ("/usr/bin/node is missing"), a message.
  if (slash !== undefined && command === undefined && !slash.name.includes("/")) {
    setNotice(fill(app.slashCommands.unknownNotice, { command: config.slashPrefix + slash.name }));
    return;
  }
  // A command is done with its text the moment it is submitted, so the next one can be typed
  // while it runs, whether it then works or answers with a refusal.
  if (command !== undefined) {
    setDraft("");
    cursor.current = 0;
  }
  const refuse = setNotice;
  let said: string | undefined;
  try {
    const result =
      shell !== undefined
        ? await runShell(shell)
        : command === undefined
          ? await actions.run(
              editing === undefined ? COMPOSER_SEND : MESSAGE_RESEND,
              invoked?.text ?? text,
            )
          : await actions.run(command.id, slash?.argument === "" ? undefined : slash?.argument);
    if (!result.ok) return refuse(result.reason);
    said = result.message;
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
  if (config.historySize > 0 && remembered.history.at(-1) !== text) {
    remembered.history = [...remembered.history, text].slice(-config.historySize);
  }
  remembered.position = undefined;
  remembered.pastes = [];
  // An action that put new text in the composer (a prompt template, say) keeps it there.
  const replaced = selectDraft(client.get(), shownSession(client, sessionId));
  cursor.current = replaced === (command === undefined ? sent : "") ? 0 : replaced.length;
  // Sent text leaves the session it was sent from, even if another one is shown by now.
  const from = selectDraft(client.get(), id) === sent ? id : shownSession(client, sessionId);
  if (selectDraft(client.get(), from) === sent) setDraft("", from);
  enterVimStart(deps.appStore, app);
  // A command's own words about what it did (`/effort` naming the level) outlast its text.
  if (said !== undefined) setNotice(said);
}
