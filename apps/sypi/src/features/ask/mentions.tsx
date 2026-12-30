import { useState, type ReactNode } from "react";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { CompletionList, useCompletionRows } from "../composer/completion-list.tsx";
import { completionRowId } from "../composer/completion-option.tsx";
import { findTrigger, type Candidate } from "../composer/providers.ts";
import type { ComposerSources } from "../composer/sources.ts";
import { useRemoteCandidates } from "../composer/use-remote-candidates.ts";
import type { KeyEvent } from "./model.ts";

/**
 * `@` file completion in a question's answer field, the composer's own providers and rows: only
 * the file prefix is live here, so commands, skills, models and references stay plain text.
 */
export function useAskMentions(view: {
  readonly app: AppStore;
  readonly sources: ComposerSources;
  readonly text: string;
  readonly setText: (text: string) => void;
}): {
  readonly list: ReactNode;
  readonly key: (event: KeyEvent) => boolean;
  /** The highlighted row's id while the list is open, for the field to name. */
  readonly active: string | undefined;
} {
  const { app, sources, text, setText } = view;
  const { config } = useEnvironment();
  const composer = config.composer;
  const workspace = useStore(app, (state) => state.runtime?.workspace) ?? process.cwd();
  const [picked, setPicked] = useState(0);
  const [dismissedFor, setDismissedFor] = useState<string | undefined>(undefined);
  const rows = useCompletionRows();
  const found = findTrigger(text, {
    ...composer,
    slashEnabled: false,
    skillEnabled: false,
    modelEnabled: false,
    refEnabled: false,
  });
  const trigger = found?.kind === "file" ? found : undefined;
  const remote = useRemoteCandidates(trigger, {
    workspace,
    config: composer,
    sources,
    sessionId: "",
  });
  const matches: readonly Candidate[] = remote?.kind === "file" && trigger ? remote.items : [];
  const open = matches.length > 0 && dismissedFor !== text;
  const selected = Math.min(picked, Math.max(0, matches.length - 1));
  const accept = (index = selected): void => {
    const choice = matches[index];
    if (choice === undefined || trigger === undefined) return;
    setPicked(0);
    setText(text.slice(0, trigger.start) + choice.replacement);
  };
  const key = (event: KeyEvent): boolean => {
    if (!open || event.modifiers.length > 0) return false;
    const take = (run: () => void): true => {
      event.preventDefault();
      event.stopPropagation();
      run();
      return true;
    };
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const step = event.key === "ArrowDown" ? 1 : -1;
      return take(() => setPicked((selected + step + matches.length) % matches.length));
    }
    if (event.key === "Escape") return take(() => setDismissedFor(text));
    // A path that is already complete lets Enter answer instead of completing again.
    if (event.key === "Tab" || (event.key === "Enter" && matches[selected]?.exact !== true))
      return take(accept);
    return false;
  };
  const current = open ? matches[selected] : undefined;
  return {
    key,
    active: current === undefined ? undefined : completionRowId(current),
    list: open ? (
      <CompletionList
        matches={matches}
        first={Math.max(0, selected - (rows - 1))}
        selected={selected}
        rows={rows}
        onPick={accept}
      />
    ) : null,
  };
}
