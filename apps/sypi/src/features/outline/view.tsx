import type { ReactElement } from "react";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { type Store } from "../../state/create-store.ts";
import { Prose } from "../../text/prose.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { PaletteSheet } from "../palette/sheet.tsx";
import { Card } from "../ui.tsx";
import { sameTurns, selectTurns, toolsText, type Turn } from "./model.ts";
import { fill } from "../../text/template.ts";

interface PickerProps {
  readonly client: ClientStore;
  readonly open: Store<boolean>;
  readonly reveal: (turn: Turn) => void;
}

function Picker({ client, open, reveal }: PickerProps): ReactElement {
  const { config } = useEnvironment();
  const turns = useStore(client, (state) => selectTurns(state, config.outline), sameTurns);
  const ui = config.outline;
  const items = turns.map((turn, index) => ({
    id: turn.id,
    label: `${index + 1}. ${turn.title}`,
    description: toolsText(turn, ui),
    keywords: turn.title,
  }));
  return (
    <PaletteSheet
      onClose={() => open.set(false)}
      title={ui.title}
      placeholder={turns.length === 0 ? ui.empty : ui.placeholder}
      emptyLabel={ui.empty}
      width={config.palette.width}
      sources={[{ id: "outline", title: ui.title, items }]}
      onAction={(item) => {
        const turn = turns.find((entry) => entry.id === item.id);
        if (turn !== undefined) reveal(turn);
      }}
    />
  );
}

/** `/outline`: search the turns of the conversation and jump to one. Costs nothing while closed. */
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
