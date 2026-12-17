import { useRef, useState, type ReactElement } from "react";
import type { DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { SearchField } from "../../ui/list.tsx";
import { ModalSheet, scrollKey, scrolled } from "../modal-sheet.tsx";
import { sections } from "./model.ts";

/** Zen's hotkey sheet: a plain list, each area's name over its actions with their keys at the right edge. */
export function ZenCheatsheetView({
  actions,
  onClose,
}: {
  readonly actions: ActionRegistry;
  readonly onClose: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const sheet = config.cheatsheet;
  const [query, setQuery] = useState("");
  const body = useRef<DirectHandle>(null);
  const list = sections(
    actions.list(),
    config.actions,
    { sheet, slashPrefix: config.composer.slashPrefix },
    query,
  );
  return (
    <ModalSheet
      label={sheet.title}
      title={sheet.title}
      onClose={onClose}
      width={config.cheatsheet.width}
      hint="type to filter   esc close"
      scrollRef={body}
      onKeyDown={(event) => {
        if (scrollKey(body.current, event.key)) event.preventDefault();
        else if (event.key === "Enter") event.preventDefault();
      }}
    >
      <div
        className="flex flex-col gap-1 pt-row-1"
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        onScroll={() => scrolled(body.current)}
      >
        <div className="pl-2">
          <SearchField
            label={sheet.title}
            placeholder={sheet.placeholder}
            value={query}
            onChange={setQuery}
            autoFocus
            onEscape={onClose}
          />
        </div>
        {list.length === 0 && <span className="pl-1 text-subtle">{sheet.emptyLabel}</span>}
        {list.map((section) => (
          <div key={section.area} className="flex flex-col px-1">
            <span className={`text-subtle ${theme.typography.strong}`}>{section.title}</span>
            {section.entries.map((entry) => (
              <div key={entry.id} className="flex flex-row gap-2 pl-4 pr-0">
                <span className="flex-1 min-w-0 truncate">{entry.title}</span>
                <span className="shrink-0 whitespace-pre">
                  {entry.keys.length === 0 ? sheet.unbound : entry.keys.join(" / ")}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </ModalSheet>
  );
}
