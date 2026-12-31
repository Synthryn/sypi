import { useRef, useState, type ReactElement } from "react";
import { TextArea, type DirectHandle, type DirectLayoutEvent } from "@synthryn/sytui";
import type { ActionResult } from "../../actions/registry.ts";
import { VIM_INSERT, VIM_NORMAL } from "../../actions/preset-meta.ts";
import type { FeatureContext } from "../feature.ts";
import { shownSession, useSubmit } from "./use-submit.ts";
import { selectDraft, selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { HarIntake } from "../har/intake.ts";
import type { ImageIntake, PasteOutcome } from "../images/intake.ts";
import { useReceiveFiles } from "../images/receive.ts";
import { CHEATSHEET_OPEN, opensCheatsheet } from "../cheatsheet/trigger.ts";
import { useUiMode } from "../../slots/slot.tsx";
import { MESSAGE_EDIT_CANCEL } from "../prompt-history/ids.ts";
import { diffEdit, matchesChord, cutWord, memoryOf, type ComposerMemory } from "./model.ts";
import { ARGUMENT_KINDS } from "./arguments.ts";
import { findTrigger, shellCommand, type ShellLine } from "./providers.ts";
import { holdWaiting, submitDraft } from "./submit-draft.ts";
import { useDoubleEscape } from "./use-double-escape.ts";
import { composerKey, vimLetter, type ComposerKeyEvent } from "./preset-keys.ts";
import { vimStep, type VimRegister } from "./vim-edit.ts";
import { useCopy } from "../tool-cards/copy.ts";
import {
  CompletionEmpty,
  CompletionList,
  completionMatches,
  popoverEmpty,
  useCompletionRows,
} from "./completion-list.tsx";
import { ArgumentHint } from "./argument-hint.tsx";
import { completionRowId } from "./completion-option.tsx";
import { ComposerFrame } from "./frame.tsx";
import { CliFrame } from "./cli.tsx";
import { useCatalog } from "./use-catalog.ts";
import { useReady } from "./use-ready.ts";
import { useRunning } from "./use-running.ts";
import { walkPrompt } from "./recall.ts";
import { useDraftRows } from "./draft-rows.ts";
import { fieldFocus, useFocusAction } from "./use-focus-action.ts";
import { useToastedNotice } from "./use-notice.ts";
import { applyDropped, useAttachMenu } from "./use-attach-menu.ts";
import { useRemoteCandidates } from "./use-remote-candidates.ts";
import { usePasteMenu } from "./use-paste-menu.ts";
import { useWholePaste } from "./whole-paste.ts";
import type { ComposerSources } from "./sources.ts";
import { toggleHelperModel } from "./helper-models.ts";
import { PLUGIN_PANEL_CLOSE } from "../plugin-views/commands.ts";
import { fieldInk } from "../../ui/text-box.tsx";
import { argumentGhost, useGhost } from "./ghost.ts";
import { ComposerMenus, useComposerBox } from "./composer-menus.tsx";
import { usePasteImage } from "./use-paste-image.ts";
import type { InterruptState } from "./exit-keys.ts";

/** Action id the composer stops a run with; the runtime adapter registers the real handler. */
export const RUN_STOP = "run.stop";

export interface ComposerProps {
  readonly context: FeatureContext;
  readonly memory: ComposerMemory;
  readonly sources: ComposerSources;
  /** Where pasted image paths are attached; without it a pasted path is text. */
  readonly intake?: ImageIntake | undefined;
  /** Where pasted `.har` paths are attached; without it a pasted path is text. */
  readonly hars?: HarIntake | undefined;
  /** Where Ctrl+C learns of this composer's open menu. */
  readonly interrupt?: InterruptState | undefined;
  /** The minimal interface: a CLI prompt, the completion list under it. */
  readonly cli?: boolean;
}

/** The default of the `composer` slot: a growing multi-line input with paste chips, history and slash completion. */
export function Composer(props: ComposerProps): ReactElement {
  const { context, memory, sources, intake, hars, interrupt, cli = false } = props;
  const Frame = cli ? CliFrame : ComposerFrame;
  const { theme, config: app, actions } = useEnvironment();
  const receive = useReceiveFiles();
  const config = app.composer;
  const { client } = context;
  const sessionId = useStore(client, (state) => state.activeSessionId) ?? "";
  const draft = useStore(client, (state) => selectDraft(state, sessionId));
  const editing = useStore(client, (state) => selectSessionUi(state, sessionId).editing);
  const running = useRunning(client, sessionId);
  const ready = useReady(draft, intake, sessionId);
  const remembered = memoryOf(memory, sessionId);
  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | undefined>(undefined);
  const [notice, setNotice, noticeFix] = useToastedNotice(app.toasts.durationMs, actions);
  const cursor = useRef(0);
  const [vimPending, setVimPending] = useState("");
  const vimRegister = useRef<VimRegister>({ text: "", linewise: false });
  const copy = useCopy();
  const input = useRef<DirectHandle>(null);
  useFocusAction(actions, input);
  const draftRows = useDraftRows(config);

  const mode = useUiMode();
  const catalog = useCatalog(actions, app.actions);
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
  const activeRow = open ? matches[selected] : undefined;
  const setDraft = (value: string, target = shownSession(client, sessionId)): void => {
    setPicked(0);
    setDismissedFor(undefined); // Esc hides the menu for that text only; any edit reopens it
    setNotice(undefined);
    // A key can reach the stand-in render after the attach moved its draft to the real session.
    client.setDraft(target, value);
  };

  const ghost = useGhost(context.app, draft, cursor, setDraft);
  const placeholder = ghost.text !== "" ? ghost.text : app.labels.composerPlaceholder;
  const argumentHint = argumentGhost(
    draft,
    config.slashPrefix,
    (name) => catalog.bySlash(name)?.argumentHint,
  );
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

  const submitNow = (taken: string | undefined): Promise<boolean> =>
    submitDraft(
      {
        client,
        sessionId,
        editing,
        remembered,
        intake,
        app,
        appStore: context.app,
        actions,
        catalog,
        sources,
        workspace,
        cursor,
        setDraft,
        setNotice,
        runShell,
      },
      taken,
    );
  const submit = useSubmit({
    client,
    sessionId,
    editing: editing !== undefined,
    cursor,
    setDraft,
    submitNow,
    holdWaiting: (waiting) => holdWaiting(waiting, { client, remembered, app }),
  });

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
    actions,
    input,
    client,
    sessionId,
    cursor,
    setDraft,
    setNotice,
  });
  /** Puts typed or pasted text into the draft: large pastes become chips, pasted files attachments. */
  const place = (value: string, inserted: string): void => {
    // A stale stand-in render pastes into the session that replaced it, and the result lands there too.
    const pastedInto = shownSession(client, sessionId);
    const dropped =
      intake?.paste(pastedInto, workspace, inserted, receive) ??
      hars?.paste(pastedInto, workspace, inserted);
    pasteMenu.edit(value, inserted);
    if (dropped !== undefined) void dropped.then(attachDropped);
  };
  const wholePaste = useWholePaste({ client, sessionId, place, field: input });
  const boxProps = useComposerBox({ input, interrupt, pasteMenu, attach });
  const shell = editing === undefined ? shellCommand(draft, config) : undefined;
  const shellMode = shell === undefined ? undefined : shell.addToContext ? "share" : "local";

  usePasteImage({ actions, client, sessionId, intake, receive, setNotice });
  const doubleEscape = useDoubleEscape(config, actions, setNotice);
  /** One normal-mode key over the draft; `keyPresets.yankToClipboard` also sends what it took to the clipboard. */
  const vimKey = (key: string): void => {
    const step = vimStep(draft, cursor.current, key, vimPending, vimRegister.current);
    setVimPending(step.pending);
    const done = step.edit;
    if (done === undefined) return;
    if (done.register !== undefined) {
      vimRegister.current = done.register;
      if (app.keyPresets.yankToClipboard) copy(done.register.text);
    }
    if (done.draft !== draft) setDraft(done.draft);
    if (done.insert === true) void actions.run(VIM_INSERT);
  };
  const onKeyDown = (event: ComposerKeyEvent): void => {
    const consume = (): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    const plain = event.modifiers.length === 0;
    if (attach.key(event) || ghost.accept(event, open || pasteMenu.open)) return consume();
    if (pasteMenu.key(event)) return consume();
    if (vimPending !== "" && event.key === "Escape") return void [consume(), setVimPending("")];
    if (doubleEscape(event, draft === "" && !running && !open)) return consume();
    const shortcut = composerKey(event, { context, sessionId, running, catalog, config: app });
    if (shortcut === null) {
      consume();
      const letter = vimLetter(event);
      if (letter !== undefined) vimKey(letter);
      return;
    }
    if (shortcut !== undefined) return void [consume(), setVimPending(""), actions.run(shortcut)];
    // The Minimal prompt hints "Shift+Tab effort".
    if (mode === "minimal" && event.key === "Tab" && matchesChord(event, "shift+tab"))
      return void [consume(), actions.run("model.effort")];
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
    // Vim: the normal-mode key also leaves insert mode over a draft (on an empty one the key map takes it).
    if (
      app.keyPresets.preset === "vim" &&
      context.app.get().vimNormal !== true &&
      !running &&
      draft !== "" &&
      matchesChord(event, app.keyPresets.vimNormal)
    )
      return void [consume(), actions.run(VIM_NORMAL)];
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
    const view = { client, sessionId, draft, remembered, config, cursor, setDraft, width };
    const walk = app.promptHistory.walk;
    if (plain && editing === undefined && walkPrompt(event.key, { ...view, walk })) consume();
  };

  return (
    <Frame
      app={context.app}
      boxProps={boxProps}
      list={
        <ComposerMenus input={input} pasteMenu={pasteMenu} attach={attach} floating={!cli}>
          {open ? (
            <>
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
              {trigger?.kind === "file" && remote?.cut === true && (
                <CompletionEmpty text={config.cutFilesLabel} />
              )}
            </>
          ) : empty ? (
            <CompletionEmpty
              text={trigger?.kind === "file" ? config.noFilesLabel : config.noSkillsLabel}
            />
          ) : null}
        </ComposerMenus>
      }
      pastes={pasteMenu.chips}
      notice={notice}
      noticeFix={noticeFix}
      vimPending={app.keyPresets.pendingHint ? vimPending : undefined}
      completion={open || pasteMenu.open ? undefined : ghost.word}
      running={running}
      ready={ready}
      draft={draft}
      rowsAt={(columns = width) => draftRows(draft, columns)}
      shell={shellMode}
      onAttach={actions.get("images.attach") === undefined ? undefined : attach.toggle}
      onSend={() => void submit()}
      onStop={() => void actions.run(RUN_STOP)}
      field={
        <div
          className="relative h-full"
          onLayoutChange={({ rect }: DirectLayoutEvent) => setWidth(rect.width)}
        >
          <TextArea
            ref={input}
            data-testid="composer-input"
            wordWrap
            {...(activeRow === undefined
              ? {}
              : { "aria-activedescendant": completionRowId(activeRow) })}
            {...fieldFocus(config.autoFocus)}
            className={() => `h-full w-full ${theme.typography.body} ${fieldInk(draft)}`}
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
              place(value, diffEdit(draft, value).inserted);
            }}
            onSelectionChange={(event) => {
              cursor.current = event.cursor;
              wholePaste.selected(event);
            }}
            onPaste={(event) => {
              wholePaste.onPaste(event);
            }}
            onKeyDown={onKeyDown}
          />
          <ArgumentHint hint={argumentHint} after={draft.length} />
        </div>
      }
    />
  );
}
