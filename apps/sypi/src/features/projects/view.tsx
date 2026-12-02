import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useNarrow } from "../../shell/responsive.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { IconButton } from "../../ui/button.tsx";
import { SearchField } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
import { matchesChord } from "../composer/model.ts";
import { windowOf } from "../library/order.ts";
import { ModalSheet } from "../modal-sheet.tsx";
import type { Projects } from "./controller.ts";
import { rowsOf } from "./model.ts";
import { detailOf, ProjectItem } from "./row.tsx";

/** Rows the sheet's title, search field, hint and padding take away from the window. */
const CHROME_ROWS = 16;

/** The searchable project switcher: arrows move, Enter opens, `alt+t` a new tab, `alt+p` pins, `alt+x` removes. */
export function ProjectsSheet({
  projects,
  app,
}: {
  readonly projects: Projects;
  readonly app: AppStore;
}): ReactElement | null {
  const open = useStore(projects.state, (s) => s.open);
  // Closing unmounts the sheet, so the next opening starts with an empty search and nothing expanded.
  return open ? <OpenSheet projects={projects} app={app} /> : null;
}

function OpenSheet({
  projects,
  app,
}: {
  readonly projects: Projects;
  readonly app: AppStore;
}): ReactElement {
  const { config } = useEnvironment();
  const state = useStore(projects.state, (s) => s);
  const current = useStore(app, (s) => s.runtime?.workspace);
  const metrics = useMetrics();
  const narrow = useNarrow();
  const { rows: screen } = useRenderContext().viewport;
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [expanded, setExpanded] = useState<string>();
  const [now] = useState(projects.now);
  const ui = config.projects;
  const words = ui.text;
  const all = rowsOf(state.list, { current, ...state }, query, ui.listSize);
  const selected = Math.min(at, Math.max(0, all.length - 1));
  // A row is its name and details lines plus the kit row's padding.
  const rowRows = Math.max(3, metrics.buttonRows + 1);
  const fit = Math.max(1, Math.floor((screen - CHROME_ROWS) / rowRows)) * rowRows;
  const [first, end] = windowOf(
    all.map((row) => rowRows + (narrow && expanded === row.path ? metrics.buttonRows : 0)),
    selected,
    fit,
  );
  const target = all[selected];
  const onKeyDown = (event: {
    key: string;
    modifiers: readonly string[];
    preventDefault(): void;
  }) => {
    const plain = event.modifiers.length === 0;
    const act = (run: () => void): void => {
      event.preventDefault();
      run();
    };
    if (plain && event.key === "Escape") act(() => projects.close());
    else if (plain && event.key === "ArrowDown")
      act(() => setAt(Math.min(selected + 1, all.length - 1)));
    else if (plain && event.key === "ArrowUp") act(() => setAt(Math.max(selected - 1, 0)));
    else if (target === undefined) return;
    else if (plain && event.key === "Enter") act(() => void projects.launch(target.path, false));
    else if (matchesChord(event, "alt+t")) act(() => void projects.launch(target.path, true));
    else if (matchesChord(event, "alt+p")) act(() => projects.pin(target.path));
    else if (matchesChord(event, "alt+x")) act(() => projects.remove(target.path));
  };
  return (
    <ModalSheet
      label={words.title}
      title={words.title}
      onClose={() => projects.close()}
      width={ui.width}
    >
      <div className="flex flex-col gap-1">
        <SearchField
          testId="projects-search"
          label={words.title}
          placeholder={words.placeholder}
          value={query}
          onChange={(value) => {
            setQuery(value);
            setAt(0);
          }}
          autoFocus
          onKeyDown={onKeyDown}
        />
        <div className="flex flex-col">
          {all.length === 0 && (
            <span className="px-2 text-subtle">
              {state.list.length === 0 ? words.empty : words.noMatch}
            </span>
          )}
          {all.slice(first, end).map((row, index) => (
            <ProjectItem
              key={row.path}
              row={row}
              detail={detailOf(row, words, config.emptyState.home.text, now, !narrow)}
              selected={first + index === selected}
              narrow={narrow}
              expanded={expanded === row.path}
              toggle={() => setExpanded(expanded === row.path ? undefined : row.path)}
              words={words}
              open={() => void projects.launch(row.path, false)}
              actions={{
                pin: () => projects.pin(row.path),
                newTab: () => void projects.launch(row.path, true),
                remove: () => projects.remove(row.path),
              }}
            />
          ))}
        </div>
        {words.hints === "" || metrics.touch ? null : (
          <span className="px-2 text-subtle">{words.hints}</span>
        )}
      </div>
    </ModalSheet>
  );
}

/** The compact home card: the newest other projects, one tap each; the header button opens the switcher. */
export function ProjectsCard({
  projects,
  app,
  openSheet,
}: {
  readonly projects: Projects;
  readonly app: AppStore;
  readonly openSheet: () => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const state = useStore(projects.state, (s) => s);
  const current = useStore(app, (s) => s.runtime?.workspace);
  const metrics = useMetrics();
  const [now] = useState(projects.now);
  const ui = config.projects;
  useEffect(() => projects.refresh(), [projects]);
  const shown = rowsOf(state.list, { current, ...state }, "", ui.listSize)
    .filter((row) => !row.current)
    .slice(0, metrics.touch ? Math.min(ui.cardSize, 2) : ui.cardSize);
  if (!ui.card || shown.length === 0) return null;
  return (
    <Card>
      <div className="flex flex-col">
        <SectionHeader
          title={ui.text.title}
          action={
            <IconButton
              icon="more"
              variant="quiet"
              size="compact"
              label={ui.text.all}
              shortcut="alt+p"
              onPress={openSheet}
            />
          }
        />
        {shown.map((row) => (
          <ProjectItem
            key={row.path}
            row={row}
            detail={detailOf(row, ui.text, config.emptyState.home.text, now, false)}
            selected={false}
            words={ui.text}
            open={() => void projects.launch(row.path, false)}
          />
        ))}
      </div>
    </Card>
  );
}
