import { useRef, useState, type ReactElement } from "react";
import { TextArea, type DirectHandle, type DirectLayoutEvent } from "sytui";
import { buildCatalog } from "../../actions/catalog.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type { FeatureContext } from "../feature.ts";
import { shownSession, useSubmit } from "./use-submit.ts";
import { selectDraft, selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { HarIntake } from "../har/intake.ts";
import type { ImageIntake, PasteOutcome } from "../images/intake.ts";
import { fill } from "../../text/template.ts";
import { useReceiveFiles } from "../images/receive.ts";
import { CHEATSHEET_OPEN, opensCheatsheet } from "../cheatsheet/trigger.ts";
import { MESSAGE_EDIT_CANCEL, MESSAGE_RESEND } from "../prompt-history/ids.ts";
import {
  diffEdit,
  expandPastes,
  matchesChord,
  cutWord,
  memoryOf,
  parseSlash,
  resolveSlash,
  visualRows,
  type ComposerMemory,
} from "./model.ts";
import { ARGUMENT_KINDS } from "./arguments.ts";
import { bareExit } from "./bare-exit.ts";
import { findTrigger, shellCommand, type ShellLine } from "./providers.ts";
import { invokeSkills, namesSkill } from "./skill-invoke.ts";
import { useDoubleEscape } from "./use-double-escape.ts";
import { composerKey, enterVimStart } from "./preset-keys.ts";
import {
  CompletionEmpty,
  CompletionList,
  completionMatches,
  popoverEmpty,
  useCompletionRows,
} from "./completion-list.tsx";
import { ComposerFrame } from "./frame.tsx";
import { usePlaceholder } from "./hint.ts";
import { MinimalFrame } from "./minimal.tsx";
import { usePromptRows } from "./minimal-rows.ts";
import { useRunning } from "./use-running.ts";
import { walkPrompt } from "./recall.ts";
import { mayAutoFocus, useFocusAction } from "./use-focus-action.ts";
import { useToastedNotice } from "./use-notice.ts";
import { AttachMenu } from "./attach-menu.tsx";
import { applyDropped, useAttachMenu } from "./use-attach-menu.ts";
import { useRemoteCandidates } from "./use-remote-candidates.ts";
import { PasteMenu } from "./paste-menu-view.tsx";
import { usePasteMenu } from "./use-paste-menu.ts";
import type { ComposerSources } from "./sources.ts";
import { toggleHelperModel } from "./helper-models.ts";
import { PLUGIN_PANEL_CLOSE } from "../plugin-views/commands.ts";
import { fieldInk } from "../../ui/text-box.tsx";
import { useGhost } from "./ghost.ts";
import { usePasteImage } from "./use-paste-image.ts";

/** Action ids the composer calls; the runtime adapter registers the real handlers under them. */
export const COMPOSER_SEND = "session.send";
export const RUN_STOP = "run.stop";

export interface ComposerProps {
  readonly context: FeatureContext;
  readonly memory: ComposerMemory;
  readonly sources: ComposerSources;
  /** Where pasted image paths are attached; without it a pasted path is text. */
  readonly intake?: ImageIntake | undefined;
  /** Where pasted `.har` paths are attached; without it a pasted path is text. */
  readonly hars?: HarIntake | undefined;
  /** The Minimal interface: a ruled prompt row with the key hint as its placeholder. */
  readonly minimal?: boolean;
}

/** The default of the `composer` slot: a growing multi-line input with paste chips, history and slash completion. */
export function Composer(props: ComposerProps): ReactElement {
  const { context, memory, sources, intake, hars, minimal = false } = props;
  const Frame = minimal ? MinimalFrame : ComposerFrame;
  const { theme, config: app, actions } = useEnvironment();
  const receive = useReceiveFiles();
  const config = app.composer;
  const { client } = context;
  const sessionId = useStore(client, (state) => state.activeSessionId) ?? "";
  const draft = useStore(client, (state) => selectDraft(state, sessionId));
  const editing = useStore(client, (state) => selectSessionUi(state, sessionId).editing);
  const running = useRunning(client, sessionId);
  const remembered = memoryOf(memory, sessionId);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useToastedNotice(app.toasts.durationMs);
  const cursor = useRef(0);
  const input = useRef<DirectHandle>(null);
  useFocusAction(actions, input);
  const rows = usePromptRows(minimal, config, visualRows(draft, width));

  const catalog = buildCatalog(actions.list(), app.actions);
  const trigger = findTrigger(
    draft,
    config,
    (name) => ARGUMENT_KINDS[catalog.bySlash(name)?.id ?? ""],
  );
  const workspace = useStore(context.app, (state) => state.runtime?.workspace) ?? process.cwd();
  const remote = useRemoteCandidates(trigger, { workspace, config, sources, sessionId });

  const matches = completionMatches(trigger, remote, catalog, config);
  const open = matches.length > 0 && dismissedFor !== draft;
  const empty = popoverEmpty(trigger, remote, open || dismissedFor === draft);
  const selected = Math.min(picked, Math.max(0, matches.length - 1));
  const completionRows = useCompletionRows();
  const first = Math.max(0, selected - (completionRows - 1));
  const setDraft = (value: string, target = shownSession(client, sessionId)): void => {
    setPicked(0);
    setDismissedFor(undefined); // Esc hides the menu for that text only; any edit reopens it
    setNotice(undefined);
    // A key can reach the stand-in render after the attach moved its draft to the real session.
    client.setDraft(target, value);
  };

  const ghost = useGhost(context.app, draft, cursor, setDraft);
  const placeholder = usePlaceholder(ghost.text, minimal);
  const accept = (index = selected): void => {
    const choice = matches[index];
    if (choice === undefined || trigger === undefined) return;
    const next = draft.slice(0, trigger.start) + choice.replacement;
    cursor.current = next.length;
    setDraft(next);
    if (trigger.kind === "model" && sessionId !== "")
      void toggleHelperModel(sources.helperModels, sessionId, choice).then(setNotice);
  };

  /** Starts the user's shell command; the runtime streams its output into the transcript. */
  const runShell = async (line: ShellLine): Promise<ActionResult> => {
    if (sessionId === "") return { ok: false, reason: "open a session to run a shell command" };
    return sources.shell(line.command, { addToContext: line.addToContext });
  };

  const submitNow = async (): Promise<void> => {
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
      setNotice(
        fill(app.slashCommands.unknownNotice, { command: config.slashPrefix + slash.name }),
      );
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
    enterVimStart(context.app, app);
    // A command's own words about what it did (`/effort` naming the level) outlast its text.
    if (said !== undefined) setNotice(said);
  };
  /** Enter is acted on once, in order, in the session shown when its turn comes. */
  const submit = useSubmit(client, sessionId, submitNow);

  const pasteMenu = usePasteMenu({
    client,
    sessionId,
    draft,
    memory: remembered,
    config,
    setDraft,
    setNotice,
  });
  const attachDropped = (outcome: PasteOutcome): void =>
    applyDropped(outcome, { client, sessionId, cursor, setNotice });
  const attach = useAttachMenu({
    images: intake !== undefined,
    input,
    client,
    sessionId,
    cursor,
    setDraft,
    setNotice,
  });

  usePasteImage({ actions, client, sessionId, intake, receive, setNotice });
  const doubleEscape = useDoubleEscape(config, actions, setNotice);
  const onKeyDown = (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
    preventDefault(): void;
    stopPropagation(): void;
  }): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const plain = event.modifiers.length === 0;
    if (attach.key(event) || ghost.accept(event, open || pasteMenu.open)) return consume();
    if (pasteMenu.key(event)) return consume();
    if (doubleEscape(event, draft === "" && !running && !open)) return consume();
    const shortcut = composerKey(event, { context, sessionId, running, catalog, config: app });
    if (shortcut !== undefined) return void [consume(), shortcut && actions.run(shortcut)];
    const cut = matchesChord(event, "alt+d") ? cutWord(draft, cursor.current) : undefined;
    if (cut !== undefined) return void [consume(), setDraft(cut)];
    if (empty && plain && event.key === "Escape") return void [consume(), setDismissedFor(draft)];
    if (open && plain) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        consume();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setPicked((selected + step + matches.length) % matches.length);
        return;
      }
      if (event.key === "Escape") {
        consume();
        setDismissedFor(draft);
        return;
      }
      // A command typed before the plugin lists load may be one of theirs: Enter sends it as typed and
      // resolveSlash waits for them, instead of completing it to a built-in that happens to match.
      const typed = trigger?.kind === "slash" && actions.loading();
      const exact = matches[selected]?.exact === true;
      if (event.key === "Tab" || (event.key === "Enter" && !exact && !typed)) {
        consume();
        accept();
        return;
      }
    }
    // Nothing to stop, no menu to dismiss: Escape closes the plugin panel above the composer.
    if (event.key === "Escape" && plain && !running && context.app.get().panelOpen === true)
      return void [consume(), actions.run(PLUGIN_PANEL_CLOSE)];
    const cancelKey = app.promptHistory.cancelKey;
    if (editing !== undefined && cancelKey !== "" && matchesChord(event, cancelKey)) {
      consume();
      void actions.run(MESSAGE_EDIT_CANCEL);
      return;
    }
    if (event.key === "Enter") {
      if (plain) {
        consume();
        void submit();
      } else if (config.newlineKey !== "" && matchesChord(event, config.newlineKey)) {
        consume();
        const at = Math.min(cursor.current, draft.length);
        cursor.current = at + 1;
        setDraft(`${draft.slice(0, at)}\n${draft.slice(at)}`);
      }
      return;
    }
    const view = { client, sessionId, draft, remembered, config, cursor, setDraft };
    const walking = { ...view, walk: app.promptHistory.walk, width };
    if (plain && editing === undefined && walkPrompt(event.key, walking)) consume();
  };

  return (
    <Frame
      app={context.app}
      list={
        pasteMenu.open ? (
          <PasteMenu
            selected={pasteMenu.picked}
            onPick={(choice) => {
              input.current?.focus();
              void pasteMenu.pick(choice);
            }}
          />
        ) : attach.open !== undefined ? (
          <AttachMenu
            options={attach.options}
            selected={attach.open}
            onPick={attach.pick}
            onHover={attach.hover}
          />
        ) : open ? (
          <CompletionList
            matches={matches}
            first={first}
            selected={selected}
            rows={completionRows}
            onPick={(index) => {
              // A tap moved the focus to the row; the keys belong in the composer.
              input.current?.focus();
              accept(index);
            }}
          />
        ) : empty ? (
          <CompletionEmpty
            text={trigger?.kind === "file" ? config.noFilesLabel : config.noSkillsLabel}
          />
        ) : null
      }
      pastes={pasteMenu.chips}
      notice={notice}
      completion={open || pasteMenu.open ? undefined : ghost.word}
      running={running}
      onAttach={actions.get("images.attach") === undefined ? undefined : attach.toggle}
      onSend={() => void submit()}
      onStop={() => void actions.run(RUN_STOP)}
      field={
        <div
          style={{ height: `${rows}rem` }}
          onLayoutChange={({ rect }: DirectLayoutEvent) => setWidth(rect.width)}
        >
          <TextArea
            ref={input}
            data-testid="composer-input"
            wordWrap
            autoFocus={mayAutoFocus(config.autoFocus)}
            className={`h-full w-full ${theme.typography.body} ${fieldInk(draft)}`}
            placeholder={placeholder}
            value={draft}
            onChange={(value) => {
              remembered.edited(draft, value);
              attach.close();
              if (
                opensCheatsheet(
                  selectDraft(client.get(), sessionId),
                  value,
                  app.cheatsheet.questionMark,
                )
              ) {
                void actions.run(CHEATSHEET_OPEN);
                return;
              }
              const inserted = diffEdit(draft, value).inserted;
              // A stale stand-in render pastes into the session that replaced it, and the result lands there too.
              const pastedInto = shownSession(client, sessionId);
              const dropped =
                intake?.paste(pastedInto, workspace, inserted, receive) ??
                hars?.paste(pastedInto, workspace, inserted);
              setDraft(pasteMenu.edit(value, inserted));
              if (dropped !== undefined) void dropped.then(attachDropped);
            }}
            onSelectionChange={(event) => {
              cursor.current = event.cursor;
            }}
            onKeyDown={onKeyDown}
          />
        </div>
      }
    />
  );
}
