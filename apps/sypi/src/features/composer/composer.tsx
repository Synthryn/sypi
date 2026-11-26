import { useEffect, useRef, useState, type ReactElement } from "react";
import { TextArea, type DirectHandle } from "sytui";
import { buildCatalog } from "../../actions/catalog.ts";
import type { ActionResult } from "../../actions/registry.ts";
import type { FeatureContext } from "../feature.ts";
import { Slot } from "../../slots/slot.tsx";
import { selectDraft } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { HarIntake } from "../har/intake.ts";
import type { ImageIntake, PasteOutcome } from "../images/intake.ts";
import { useReceiveFiles } from "../images/receive.ts";
import {
  collapsePaste,
  diffEdit,
  expandPastes,
  matchesChord,
  memoryOf,
  parseSlash,
  visualRows,
  type ComposerMemory,
} from "./model.ts";
import {
  findTrigger,
  pathCandidates,
  shellCommand,
  skillCandidates,
  slashCandidates,
  type Candidate,
  type ProviderKind,
  type ShellLine,
} from "./providers.ts";
import { skillRoots } from "./shell.ts";
import type { ComposerSources } from "./sources.ts";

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
}

const NO_MODIFIERS = (modifiers: readonly string[]): boolean => modifiers.length === 0;

/** The default of the `composer` slot: a growing multi-line input with paste chips, history and slash completion. */
export function Composer({ context, memory, sources, intake, hars }: ComposerProps): ReactElement {
  const { theme, config: app, actions } = useEnvironment();
  const receive = useReceiveFiles();
  const config = app.composer;
  const { client } = context;
  const { pad, padCard, gap } = theme.spacing[app.density];

  const sessionId = useStore(client, (state) => state.activeSessionId) ?? "";
  const draft = useStore(client, (state) => selectDraft(state, sessionId));
  const running = useStore(client, (state) =>
    Object.values(state.entities.runs).some(
      (run) => run.sessionId === sessionId && run.status === "running",
    ),
  );
  const remembered = memoryOf(memory, sessionId);

  const [width, setWidth] = useState(0);
  const [picked, setPicked] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const cursor = useRef(0);
  const field = useRef<DirectHandle>(null);
  const input = useRef<DirectHandle>(null);
  // The host reports geometry after a commit; read it back so soft wraps count toward the height.
  useEffect(() => {
    const measured = field.current?.getRect()?.width;
    if (measured !== undefined && measured !== width) setWidth(measured);
  });

  // Panes and pages that held focus hand it back through this action.
  useEffect(
    () =>
      actions.provide({
        id: "composer.focus",
        title: "Focus the composer",
        palette: false,
        run: () => input.current?.focus(),
      }),
    [actions],
  );

  const rows = Math.min(
    Math.max(config.minRows, config.maxRows),
    Math.max(config.minRows, visualRows(draft, width)),
  );

  const catalog = buildCatalog(actions.list(), app.actions);
  const trigger = findTrigger(draft, config);
  const workspace = useStore(context.app, (state) => state.runtime?.workspace) ?? process.cwd();
  const [remote, setRemote] = useState<{ kind: ProviderKind; items: Candidate[] } | undefined>(
    undefined,
  );
  const kind = trigger?.kind;
  const query = trigger?.query;
  // File and skill lists load asynchronously; typing on cancels the load in flight.
  useEffect(() => {
    if (kind !== "file" && kind !== "skill") {
      setRemote(undefined);
      return;
    }
    const abort = new AbortController();
    const typed = query ?? "";
    const load = async (): Promise<void> => {
      let items: Candidate[] = [];
      try {
        items =
          kind === "file"
            ? pathCandidates(await sources.paths(workspace, abort.signal), typed, config)
            : skillCandidates(
                await sources.skills(workspace, skillRoots(config.skillRoots), abort.signal),
                typed,
                config,
              );
      } catch {
        // A failed or cancelled listing shows no rows; a cancelled one is also dropped below.
      }
      if (!abort.signal.aborted) setRemote({ kind, items });
    };
    void load();
    return () => abort.abort();
  }, [kind, query, workspace, config, sources]);

  const matches: readonly Candidate[] =
    trigger === undefined
      ? []
      : trigger.kind === "slash"
        ? slashCandidates(
            catalog.actions.filter((action) => !action.hidden),
            trigger.query,
            config,
          )
        : remote?.kind === trigger.kind
          ? remote.items
          : [];
  const open = matches.length > 0 && dismissedFor !== draft;
  const selected = Math.min(picked, Math.max(0, matches.length - 1));
  const first = Math.max(0, selected - (config.completionRows - 1));

  const setDraft = (value: string): void => {
    setPicked(0);
    setNotice(undefined);
    client.setDraft(sessionId, value);
  };

  const accept = (): void => {
    const choice = matches[selected];
    if (choice === undefined || trigger === undefined) return;
    const next = draft.slice(0, trigger.start) + choice.replacement;
    cursor.current = next.length;
    setDraft(next);
  };

  /** Starts the user's shell command; the runtime streams its output into the transcript. */
  const runShell = async (line: ShellLine): Promise<ActionResult> => {
    if (sessionId === "") return { ok: false, reason: "open a session to run a shell command" };
    return sources.shell(line.command, { addToContext: line.addToContext });
  };

  const submit = async (): Promise<void> => {
    const typed = expandPastes(draft, remembered.pastes).trimEnd();
    // Images alone are a prompt too: the runtime needs some text to send them with.
    const withImages = typed.trim() === "" && (intake?.drafts.get()[sessionId]?.length ?? 0) > 0;
    const text = withImages ? app.images.emptyPrompt : typed;
    if (text.trim() === "") {
      // Enter on an empty composer is how a stopped run is continued; the send action decides.
      await actions.run(COMPOSER_SEND);
      return;
    }
    const shell = shellCommand(text, config);
    const slash = config.slashEnabled ? parseSlash(text, config.slashPrefix) : undefined;
    const command = slash === undefined ? undefined : catalog.bySlash(slash.name);
    try {
      const result =
        shell !== undefined
          ? await runShell(shell)
          : command === undefined
            ? await actions.run(COMPOSER_SEND, text)
            : await actions.run(command.id, slash?.argument === "" ? undefined : slash?.argument);
      if (!result.ok) {
        setNotice(result.reason);
        return;
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      return;
    }
    if (config.historySize > 0 && remembered.history.at(-1) !== text) {
      remembered.history = [...remembered.history, text].slice(-config.historySize);
    }
    remembered.position = undefined;
    remembered.pastes = [];
    // An action that put new text in the composer (a prompt template, say) keeps it there.
    const replaced = selectDraft(client.get(), sessionId);
    cursor.current = replaced === draft ? 0 : replaced.length;
    if (replaced === draft) setDraft("");
  };

  const recall = (step: -1 | 1): boolean => {
    const { history } = remembered;
    if (history.length === 0) return false;
    const at = remembered.position;
    let next: number | undefined;
    if (step === -1) {
      if (at === undefined) remembered.stash = draft;
      next = Math.max(0, (at ?? history.length) - 1);
    } else {
      if (at === undefined) return false;
      next = at + 1 < history.length ? at + 1 : undefined;
    }
    remembered.position = next;
    const value = next === undefined ? remembered.stash : (history[next] ?? "");
    cursor.current = value.length;
    setDraft(value);
    return true;
  };

  /** A path dropped on the terminal arrives as a paste: attach the image, or say why not. */
  const attachDropped = (outcome: PasteOutcome): void => {
    if (outcome.strip !== undefined) {
      const current = selectDraft(client.get(), sessionId);
      const next = current.replace(outcome.strip, "");
      cursor.current = Math.min(cursor.current, next.length);
      setDraft(next);
    }
    if (outcome.notice !== undefined) setNotice(outcome.notice);
  };

  const expand = (token: string): void => {
    const paste = remembered.pastes.find((p) => p.token === token);
    if (paste === undefined) return;
    remembered.pastes = remembered.pastes.filter((p) => p !== paste);
    setDraft(draft.replace(token, () => paste.text));
  };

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
    const plain = NO_MODIFIERS(event.modifiers);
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
      const exact = matches[selected]?.exact === true;
      if (event.key === "Tab" || (event.key === "Enter" && !exact)) {
        consume();
        accept();
        return;
      }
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
    if (!plain || config.historySize === 0) return;
    const at = Math.min(cursor.current, draft.length);
    const columns = width > 0 ? width : Number.POSITIVE_INFINITY;
    // shortcut: wrapped lines count only by width, so Up/Down on a wrapped first/last row may still recall history
    if (
      event.key === "ArrowUp" &&
      !draft.slice(0, at).includes("\n") &&
      at <= columns &&
      recall(-1)
    ) {
      consume();
    } else if (
      event.key === "ArrowDown" &&
      !draft.slice(at).includes("\n") &&
      draft.length - at < columns &&
      recall(1)
    ) {
      consume();
    }
  };

  const chips = remembered.pastes.filter((paste) => draft.includes(paste.token));

  return (
    <div className={`flex flex-col ${pad}`}>
      {open ? (
        <div
          className={`flex flex-col border border-border bg-raised ${theme.radius.card} ${theme.elevation.popover}`}
        >
          {matches.slice(first, first + config.completionRows).map((item, offset) => (
            <div
              key={item.key}
              className={`flex flex-row items-center gap-2 px-2 rounded-md text-ink ${
                first + offset === selected ? "bg-selected" : ""
              }`}
            >
              <span className="font-bold">{item.label}</span>
              {item.aliases.length > 0 ? (
                <span className="text-subtle">{item.aliases.join(" ")}</span>
              ) : null}
              <span className="flex-1 text-subtle overflow-hidden whitespace-nowrap text-ellipsis">
                {item.detail}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      <div
        className={`flex flex-col border border-border bg-raised ${theme.radius.card} ${padCard}`}
      >
        <div className="flex flex-row">
          <span className="text-accent">{theme.icons.prompt} </span>
          <div className="flex-1" style={{ height: `${rows}rem` }} ref={field}>
            <TextArea
              ref={input}
              autoFocus={config.autoFocus}
              className={`h-full w-full ${theme.typography.body} text-ink`}
              placeholder={app.labels.composerPlaceholder}
              value={draft}
              onChange={(value) => {
                remembered.position = undefined;
                const inserted = diffEdit(draft, value).inserted;
                const dropped =
                  intake?.paste(sessionId, workspace, inserted, receive) ??
                  hars?.paste(sessionId, workspace, inserted);
                setDraft(collapsePaste(draft, value, remembered.pastes, config));
                if (dropped !== undefined) void dropped.then(attachDropped);
              }}
              onSelectionChange={(event) => {
                cursor.current = event.cursor;
              }}
              onKeyDown={onKeyDown}
            />
          </div>
        </div>
        <Slot id="composer.attachments" />
        <Slot id="composer.attachments.har" />
        <div className={`flex flex-row items-center ${gap}`}>
          {chips.map((paste) => (
            <button
              key={paste.token}
              className={`bg-surface text-subtle px-1 ${theme.radius.control}`}
              onClick={() => expand(paste.token)}
            >
              {paste.token}
            </button>
          ))}
          <span className="flex-1 text-danger">{notice ?? ""}</span>
          <button
            className={`bg-accent text-on-accent px-2 ${theme.radius.control}`}
            onClick={() => {
              if (running) void actions.run(RUN_STOP);
              else void submit();
            }}
          >
            {running ? config.stopLabel : config.sendLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
