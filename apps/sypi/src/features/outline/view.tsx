import type { ReactElement } from "react";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { Prose } from "../../text/prose.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Dialog, Menu, MenuItem, Modal, ModalOverlay, useRenderContext } from "sytui";
import type { OutlineConfig } from "../../config/domains/outline.ts";
import { Rounded, useCappedRow } from "../../ui/rounded.tsx";
import { useModalOpen } from "../../ui/modals-open.ts";
import { Card } from "../ui.tsx";
import { sameTurns, selectTurns, toolsText, type Turn } from "./model.ts";
import { fill } from "../../text/template.ts";

interface PickerProps {
  readonly client: ClientStore;
  readonly open: Store<boolean>;
  readonly reveal: (turn: { readonly id: string }) => void;
}

/** One row of the popover: a request, or a heading of its reply indented by its level. */
interface Row {
  readonly key: string;
  /** The message a choice scrolls to. */
  readonly id: string;
  readonly label: string;
  /** Heading depth, 0 for the request itself. */
  readonly level: number;
  readonly note: string;
}

function rowsOf(turns: readonly Turn[], ui: OutlineConfig): readonly Row[] {
  return turns.flatMap((turn, index) => [
    {
      key: turn.id,
      id: turn.id,
      label: `${index + 1}. ${turn.title}`,
      level: 0,
      note: toolsText(turn, ui),
    },
    ...turn.headings.map((heading, at) => ({
      key: `${turn.id}#${at}`,
      id: heading.id,
      label: heading.title,
      level: Math.min(Math.max(heading.level - 1, 1), 3),
      note: "",
    })),
  ]);
}

// Two cells per level under the request's number; text layout drops leading spaces, so padding.
const INDENT = ["", "pl-2", "pl-4", "pl-6"] as const;

// Held down, a row sinks a layer below its hover (the page's layer), so the press shows under the pointer.
const ROW =
  "flex flex-row items-center w-full gap-2 px-2 data-[hovered]:bg-surface data-[pressed]:bg-canvas data-[focus-visible]:bg-selected";

function Picker({ client, open, reveal }: PickerProps): ReactElement {
  const { config, theme, actions } = useEnvironment();
  // A percentage width does not cap a cell-sized dialog, so a narrow terminal is measured.
  const { columns } = useRenderContext().viewport;
  const ui = config.outline;
  const turns = useStore(client, (state) => selectTurns(state, ui), sameTurns);
  const invokerId = useModalOpen(actions);
  const row = useCappedRow(`${ROW} rounded-control`, "px-2");
  const rows = rowsOf(turns, ui);
  const close = (): void => open.set(false);
  return (
    <ModalOverlay
      isOpen
      isDismissable
      {...(invokerId === undefined ? {} : { invokerId })}
      onOpenChange={(next) => !next && close()}
      className="w-full h-full flex flex-col items-center justify-center px-2 py-row-1"
    >
      <Modal className="max-h-full">
        <Dialog
          aria-label={ui.placeholder}
          data-testid="outline-popover"
          className={`flex flex-col max-h-full rounded-card ${theme.typography.chrome}`}
          style={{ width: `${Math.min(config.palette.width, columns - 2)}ch` }}
        >
          <Rounded
            fill="bg-raised"
            radius="rounded-card"
            pad="px-1"
            cellPad=""
            frame="w-full max-h-full"
            className="flex flex-col min-h-0"
          >
            <span className={`px-2 ${theme.typography.strong} text-ink`}>{ui.title}</span>
            <Menu
              aria-label={ui.title}
              autoFocus="first"
              shouldFocusWrap
              onAction={(key) => {
                const chosen = rows.find((entry) => entry.key === key);
                if (chosen !== undefined) reveal(chosen);
              }}
              className="flex flex-col w-full min-h-0 overflow-y-auto"
              renderEmptyState={() => <span className="px-2 text-subtle">{ui.empty}</span>}
            >
              {rows.map((entry) => (
                <MenuItem
                  key={entry.key}
                  id={entry.key}
                  data-testid={`outline-row-${entry.key}`}
                  textValue={entry.label}
                  className={row.className}
                >
                  {(state) =>
                    row.children(
                      state,
                      <>
                        <span
                          className={`truncate flex-1 ${entry.level === 0 ? `${theme.typography.strong} text-ink` : `${INDENT[entry.level]} text-subtle`}`}
                        >
                          {entry.label}
                        </span>
                        {entry.note !== "" && (
                          <span className={`shrink-0 ${theme.typography.footnote}`}>
                            {entry.note}
                          </span>
                        )}
                      </>,
                      "flex flex-row items-center gap-2 min-w-0 w-full",
                    )
                  }
                </MenuItem>
              ))}
            </Menu>
          </Rounded>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

/** `/outline`: a popover of the requests and reply headings; Enter jumps to one. Costs nothing while closed. */
export function OutlinePicker(props: PickerProps): ReactElement | null {
  return useStore(props.open, (value) => value) ? <Picker {...props} /> : null;
}

/** The turns as a sidebar column; pressing one scrolls the transcript to it. */
export function OutlineList({
  app,
  client,
  reveal,
}: {
  readonly app: AppStore;
  readonly client: ClientStore;
  readonly reveal: (turn: Turn) => void;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const turns = useStore(client, (state) => selectTurns(state, config.outline), sameTurns);
  const ui = config.outline;
  // Asked for with the sidebar key, it shows even before there is a turn to list.
  const asked = useStore(app, (state) => state.sidebars?.right === true);
  if (turns.length < ui.minTurns && !asked) return null;
  if (turns.length === 0)
    return (
      <div className={`flex flex-col px-1 ${theme.typography.chrome}`}>
        <Card>
          <Prose text={ui.title} className={`${theme.typography.strong} text-ink`} />
          <Prose text={ui.empty} className="text-subtle" />
        </Card>
      </div>
    );
  // Every entry is an accessible control, so the list is bounded however long the session is.
  const skipped = Math.max(0, turns.length - ui.sidebarMax);
  return (
    <div className={`flex flex-col px-1 ${theme.typography.chrome}`}>
      <Card>
        <Prose text={ui.title} className={`${theme.typography.strong} text-ink`} />
        {skipped > 0 && (
          <Prose text={fill(ui.earlierLabel, { n: skipped })} className="text-subtle" />
        )}
        {turns.slice(skipped).map((turn, at) => {
          const index = skipped + at;
          return (
            <div key={turn.id} className="flex flex-col">
              <button
                data-testid={`outline-turn-${turn.id}`}
                className="text-left"
                onClick={() => reveal(turn)}
              >
                <Prose text={`${index + 1}. ${turn.title}`} className="text-ink" />
              </button>
              {turn.tools > 0 && <Prose text={toolsText(turn, ui)} className="text-subtle pl-2" />}
            </div>
          );
        })}
      </Card>
    </div>
  );
}
