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
  // A word no action answers to is an unknown command: clear the draft and tell the user;
  // a name holding `/` is a path ("/usr/bin/node is missing"), a message.
  if (slash !== undefined && command === undefined && !slash.name.includes("/")) {
    setDraft("", id);
    cursor.current = 0;
    setNotice(fill(app.slashCommands.unknownNotice, { command: config.slashPrefix + slash.name }));
    return;
  }
  // A command is done with its text the moment it is submitted, so the next one can be typed
  // while it runs, whether it then works or answers with a refusal. So is a message sent while the
  // runtime starts: it shows in the transcript and waits there, and a refused one comes back.
  const held =
    command === undefined &&
    shell === undefined &&
    editing === undefined &&
    id === CONNECTING_SESSION;
  if (command !== undefined || held) {
    setDraft("");
    cursor.current = 0;
  }
  // A taken message stays in the stand-in: the screen leaves it for the session that has it.
  const withdraw = held ? holdMessage(client, text) : undefined;
  const refuse = (reason: string, fix?: string): void => {
    withdraw?.();
    const shown = shownSession(client, sessionId);
    if (held && selectDraft(client.get(), shown) === "") {
      setDraft(sent, shown);
      cursor.current = sent.length;
    }
    setNotice(reason, fix);
  };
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
    if (!result.ok) return refuse(result.reason, result.fix);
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
  remembered.pastes = [];
  enterVimStart(deps.appStore, app);
  if (said !== undefined) setNotice(said);
  if (held) return; // what is in the composer now was typed after the Enter
  // An action that put new text in the composer (a prompt template, say) keeps it there.
  const replaced = selectDraft(client.get(), shownSession(client, sessionId));
  cursor.current = replaced === (command === undefined ? sent : "") ? 0 : replaced.length;
  // Sent text leaves the session it was sent from, even if another one is shown by now.
  const from = selectDraft(client.get(), id) === sent ? id : shownSession(client, sessionId);
  if (selectDraft(client.get(), from) === sent) setDraft("", from);
}
