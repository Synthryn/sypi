import type { ReactElement } from "react";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { LeftoverSource, LeftoverView } from "../../runtime/leftovers.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCardRows } from "../../ui/card-rows.ts";
import { Column } from "../../ui/column.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, ScrollBox, useGrantGate } from "../../ui/grant-text.tsx";
import { Button, MoreBelow, Reveal, Row, useMoreBelow } from "../../ui/index.ts";
import { LongText } from "../../ui/long-text-view.tsx";
import { dockRows } from "../../ui/metrics.ts";
import { useGuard } from "../../ui/press-guard.ts";
import { Card } from "../../ui/surfaces.tsx";
import { ConfirmDialog } from "../confirm-dialog.tsx";
import { revealIn } from "../extensions/reveal.ts";
import { rowText, type LeftoverControl } from "./model.ts";

/** What applying one leftover changes: its row and every file, each on its own line. */
function Changes({ item }: { readonly item: LeftoverView }): ReactElement {
  const { config } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className="break-words text-ink">
        {showForApproval(rowText(config.leftovers.row, item))}
      </span>
      <LongText
        className="text-subtle break-words"
        text={item.files.map((file) => showForApproval(file)).join("\n")}
      />
    </div>
  );
}

function Leftover({
  item,
  control,
}: {
  readonly item: LeftoverView;
  readonly control: LeftoverControl;
}): ReactElement {
  const { config } = useEnvironment();
  const settings = config.leftovers;
  const gate = useGrantGate(JSON.stringify(item));
  // The card appears by itself: a press meant for what was there before applies nothing.
  const ready = useGuard(config.ask.permissionGuardMillis);
  const apply = (): void => {
    if (ready) gate.allow(() => void control.settle("apply", [item.id]));
  };
  return (
    <div className="flex flex-col shrink-0">
      <GrantText gate={gate}>
        <Changes item={item} />
      </GrantText>
      <Row wrap gap={1}>
        <GrantButton rest={gate.rest} label={settings.applyLabel} onPress={apply} />
        <Button
          label={settings.discardLabel}
          variant="destructive"
          iconOnly={false}
          onPress={() => void control.settle("discard", [item.id])}
        />
      </Row>
    </div>
  );
}

export function LeftoverCard({
  source,
  control,
}: {
  readonly source: LeftoverSource;
  readonly control: LeftoverControl;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const items = useStore(source.items, (state) => state);
  const ui = useStore(control.ui, (state) => state);
  const rows = useCardRows();
  const { below, scroller, track } = useMoreBelow();
  const settings = config.leftovers;
  if (!settings.enabled || items.length === 0) return null;
  const { gap } = theme.spacing[config.density];
  return (
    <Column
      className="min-h-0 shrink"
      style={{ maxHeight: `${dockRows(config.layout.dockMaxRows, rows)}rem` }}
    >
      <Card
        compact
        fill="bg-surface"
        outline="border-warning"
        className={`min-h-0 shrink ${theme.typography.body}`}
      >
        <div {...track} className={`flex flex-col min-h-0 shrink overflow-y-auto ${gap}`}>
          <Reveal.Provider value={(target) => revealIn(scroller.current, target)}>
            <ScrollBox.Provider value={scroller}>
              <div className={`flex flex-row shrink-0 ${gap}`}>
                <span className="text-warning">{theme.icons.warning}</span>
                <span className={`${theme.typography.strong} text-warning`}>{settings.title}</span>
              </div>
              {items.map((item) => (
                <Leftover key={item.id} item={item} control={control} />
              ))}
              {ui.failure !== undefined && (
                <span className="shrink-0 text-danger break-words">{`${settings.failed}: ${ui.failure}`}</span>
              )}
            </ScrollBox.Provider>
          </Reveal.Provider>
        </div>
        <MoreBelow below={below} scroller={scroller} />
      </Card>
    </Column>
  );
}

/** Asks before every leftover is applied at once: exactly those it lists are. */
export function ApplyAllDialog({
  control,
}: {
  readonly control: LeftoverControl;
}): ReactElement | null {
  const { config } = useEnvironment();
  const { asking } = useStore(control.ui, (state) => state);
  if (asking === undefined) return null;
  return (
    <ConfirmDialog
      title={config.leftovers.applyAllTitle}
      message={
        <div className="flex flex-col gap-1">
          {asking.map((item) => (
            <Changes key={item.id} item={item} />
          ))}
        </div>
      }
      confirm={config.leftovers.applyLabel}
      grants={JSON.stringify(asking)}
      width={80}
      testId="leftovers-apply-dialog"
      onConfirm={() => void control.applyAsked()}
      onClose={control.cancel}
    />
  );
}
