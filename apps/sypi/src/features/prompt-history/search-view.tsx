import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { TextArea } from "sytui";
import { buildCatalog } from "../../actions/catalog.ts";
import type { SavedMessageHit } from "../../runtime/control.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { matchesChord } from "../composer/model.ts";
import { Button } from "../../ui/button.tsx";
import { ListRow } from "../../ui/list.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { PROMPT_SEARCH } from "./ids.ts";
import { keyName, loadedPrompts, rankPrompts, type Prompt } from "./model.ts";
import type { Recall, SearchState } from "./recall.ts";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";
import { Rounded } from "../../ui/rounded.tsx";

/** How long typing pauses before the saved sessions are searched. */
const SAVED_DELAY_MS = 150;

const oneLine = (text: string): string => text.replace(/\s+/gu, " ").trim();

const fromHit = (hit: SavedMessageHit): Prompt => ({
  key: `${hit.submissionId}:${hit.sequence}`,
  text: hit.excerpt,
  sessionId: hit.sessionId,
  saved: true,
  submissionId: hit.submissionId,
  sequence: hit.sequence,
});

/**
 * Prompts of other sessions found in the saved messages for `query`; nothing while the search is
 * not over every session, the query is empty or the runtime keeps no saved messages. `error` is
 * why the search failed, when it did: the list is empty then, but not because nothing matched.
 */
function useSavedPrompts(
  recall: Recall,
  active: boolean,
  query: string,
): { prompts: Prompt[] | "loading"; error: string | undefined } {
  const [found, setFound] = useState<
    { query: string; prompts: Prompt[]; error?: string } | undefined
  >(undefined);
  const wanted = active && query.trim() !== "" ? query.trim() : undefined;
  useEffect(() => {
    const recorded = recall.recorded();
    if (wanted === undefined || recorded === undefined) {
      setFound(undefined);
      return;
    }
    let live = true;
    const search = async (): Promise<void> => {
      let next: { query: string; prompts: Prompt[]; error?: string };
      try {
        const page = await recorded.search(wanted);
        next = {
          query: wanted,
          prompts: page.items.filter((hit) => hit.kind === "user").map(fromHit),
        };
      } catch (error) {
        next = {
          query: wanted,
          prompts: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
      if (live) setFound(next);
    };
    const timer = setTimeout(() => void search(), SAVED_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [recall, wanted]);
  if (wanted === undefined || recall.recorded() === undefined)
    return { prompts: [], error: undefined };
  return found?.query === wanted
    ? { prompts: found.prompts, error: found.error }
    : { prompts: "loading", error: undefined };
}

/** The prompt search: a field, scope tabs, the matching prompts and a preview of the highlighted one. */
export function SearchView({
  state,
  recall,
}: {
  readonly state: Store<SearchState | undefined>;
  readonly recall: Recall;
}): ReactElement | null {
  const open = useStore(state, (value) => value);
  const { config, theme, actions } = useEnvironment();
  const ui = config.promptHistory;
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState(0);
  // What the field holds now: keys typed in one burst reach the key handler before the render that shows them.
  const typed = useRef("");
  const everySession = open?.scope === "all";
  const sessionId = open?.sessionId ?? "";
  const { prompts: saved, error: savedError } = useSavedPrompts(
    recall,
    everySession && ui.searchSaved,
    query,
  );
  // Keys typed right after the search was asked for can reach the composer before the field has the
  // focus: what it gained since then belongs in the field, and the composer gets its draft back.
  const draft = useStore(recall.client, (s) => s.ui[sessionId]?.draft ?? "");
  const closed = open === undefined;
  useEffect(() => {
    if (closed) {
      typed.current = "";
      setQuery("");
      setPicked(0);
    }
  }, [closed]);
  useEffect(() => {
    if (open === undefined || draft === open.draft || !draft.startsWith(open.draft)) return;
    recall.client.setDraft(sessionId, open.draft);
    typed.current += draft.slice(open.draft.length).replaceAll("\n", "");
    setQuery(typed.current);
    setPicked(0);
  }, [draft, open, recall.client, sessionId]);
  const known = useStore(recall.client, (s) => s.entities);
  const results = useMemo(() => {
    const loaded = rankPrompts(
      loadedPrompts(recall.client.get(), sessionId, everySession),
      query,
      ui.maxResults,
    );
    const listed = new Set(loaded.map((prompt) => oneLine(prompt.text)));
    const more = saved === "loading" ? [] : saved.filter((p) => !listed.has(oneLine(p.text)));
    return [...loaded, ...more].slice(0, ui.maxResults);
    // `known` changes when the client's messages do; the callback reads them through `recall.client`.
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `known` is an invalidation trigger for a store read outside React state
  }, [recall, sessionId, everySession, query, saved, ui.maxResults, known]);
  if (open === undefined) return null;
  const at = Math.min(picked, Math.max(0, results.length - 1));
  const current = results[at];
  const cycleKeys =
    buildCatalog(actions.list(), config.actions).actions.find((a) => a.id === PROMPT_SEARCH)
      ?.keys ?? [];
  const choose = (prompt: Prompt | undefined): void => {
    if (prompt !== undefined) void recall.insert(prompt);
  };
  const preview = (current?.text ?? "").split("\n").slice(0, ui.previewRows);
  const tab = (scope: SearchState["scope"], label: string): ReactElement => (
    <Button
      label={label}
      size="compact"
      variant={open.scope === scope ? "primary" : "quiet"}
      iconOnly={false}
      testId={`history-scope-${scope}`}
      onPress={() => recall.setScope(scope)}
    />
  );
  return (
    <ModalSheet
      label={ui.searchTitle}
      title={ui.searchTitle}
      onClose={() => recall.close()}
      width={ui.width}
      footer={
        <span className={`flex-1 truncate ${theme.typography.footnote} text-subtle`}>
          {fill(ui.hints, { key: keyName(cycleKeys[0] ?? "") })}
        </span>
      }
    >
      <div className="flex flex-col gap-1">
        <div className="flex flex-row items-center gap-2">
          {tab("session", ui.scopeSession)}
          {tab("all", ui.scopeAll)}
        </div>
        <div
          className={`px-2 bg-raised focus-within:ring-2 focus-within:ring-ring rounded-field`}
          style={{ height: "1rem" }}
        >
          <TextArea
            data-testid={"history-search"}
            autoFocus
            className={`h-full w-full ${fieldInk(query)}`}
            placeholder={ui.searchPlaceholder}
            value={query}
            onChange={(value) => {
              typed.current = value.replaceAll("\n", "");
              setQuery(typed.current);
              setPicked(0);
            }}
            onKeyDown={(event) => {
              const consume = (): void => {
                event.preventDefault();
                event.stopPropagation();
              };
              if (cycleKeys.some((chord) => matchesChord(event, chord))) {
                consume();
                recall.setScope(open.scope === "session" ? "all" : "session");
              } else if (event.modifiers.length === 0 && event.key === "Enter") {
                consume();
                // Before the render of the latest keys, `current` answers an older query.
                choose(
                  typed.current === query
                    ? current
                    : rankPrompts(
                        loadedPrompts(recall.client.get(), sessionId, everySession),
                        typed.current,
                        ui.maxResults,
                      )[0],
                );
              } else if (event.modifiers.length === 0 && event.key === "ArrowDown") {
                consume();
                setPicked(results.length === 0 ? 0 : (at + 1) % results.length);
              } else if (event.modifiers.length === 0 && event.key === "ArrowUp") {
                consume();
                setPicked(results.length === 0 ? 0 : (at - 1 + results.length) % results.length);
              }
            }}
          />
        </div>
        <div className="flex flex-col">
          {results.length === 0 && (
            <span className="px-2 text-subtle">{saved === "loading" ? ui.loading : ui.empty}</span>
          )}
          {results.map((prompt, index) => (
            <ListRow
              key={prompt.key}
              title={oneLine(prompt.text)}
              selected={index === at}
              tabStop={false}
              {...(prompt.saved
                ? {
                    accessory: <span className="text-subtle">{ui.savedMark}</span>,
                  }
                : {})}
              onPress={() => choose(prompt)}
            />
          ))}
          {saved === "loading" && results.length > 0 && (
            <span className="px-2 text-subtle">{ui.loading}</span>
          )}
          {savedError !== undefined && (
            <span className="px-2 text-danger">
              {fill(ui.searchFailed, { reason: savedError })}
            </span>
          )}
        </div>
        {ui.previewRows > 0 && current !== undefined && (
          <Rounded
            fill="bg-raised"
            radius="rounded-control"
            pad="px-2"
            cellPad="px-0"
            className="flex flex-col"
          >
            <span className={`${theme.typography.chrome} text-subtle`}>{ui.previewHeading}</span>
            <span className="break-words text-ink">{preview.join("\n")}</span>
          </Rounded>
        )}
      </div>
    </ModalSheet>
  );
}
