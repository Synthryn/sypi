import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { maskForDisplay, maskPatchForDisplay, maskResultForDisplay } from "../../redaction.ts";
import { useStore } from "../../state/store.ts";
import { Chip } from "../plugin-views/grid.tsx";
import { DiffBody } from "../tool-cards/diff-body.tsx";
import { CommandResult } from "../tool-cards/command-result.tsx";
import { StructuredResult } from "../tool-cards/structured.tsx";
import { Button } from "../../ui/button.tsx";
import type { Originals } from "./model.ts";
import {
  commandOf,
  diffOf,
  fileOf,
  humanize,
  kindOfStored,
  operationRows,
  statusOf,
  textOf,
  type Stored,
} from "./stored.ts";
import { fill } from "../../text/template.ts";

type Props = { readonly page: Originals; readonly stored: Stored };

const STATUS_TONE: Readonly<Record<string, "success" | "warning" | "danger">> = {
  completed: "success",
  partial: "warning",
  reconcile: "warning",
  unknown: "warning",
  failed: "danger",
  denied: "danger",
};

/** The tool, its file, how it ended and what the runtime keeps of it; Pin and Raw on the right. */
export function StoredHeader({ page, stored }: Props): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.originals;
  const { gap } = theme.spacing[config.density];
  const state = useStore(page.state, (s) => s);
  const kind = kindOfStored(stored);
  const title = config.tools.titles[kind] || humanize(textOf(stored.operation["kind"]));
  const file = fileOf(stored);
  const status = statusOf(stored);
  return (
    <div className={`flex flex-row flex-wrap items-center px-2 py-1 ${gap}`}>
      <span className={`${theme.typography.strong} text-ink`}>{title}</span>
      {file !== "" && (
        <span className={`text-ink ${theme.typography.mono}`}>{maskForDisplay(file, config)}</span>
      )}
      {status !== "" && <Chip tone={STATUS_TONE[status] ?? "neutral"}>{status}</Chip>}
      {state.capture?.partial === true && <Chip tone="warning">{ui.partialChip}</Chip>}
      {state.pinned === true && <Chip tone="info">{ui.pinnedChip}</Chip>}
      {state.retention !== undefined && (
        <Chip tone="neutral">{fill(ui.retention, { days: state.retention.days })}</Chip>
      )}
      <div className="flex-1" />
      {state.pinned !== undefined && (
        <Button
          size="compact"
          refocus
          label={state.pinned ? ui.unpinLabel : ui.pinLabel}
          onPress={() => void page.togglePin()}
        />
      )}
      <Button
        size="compact"
        refocus
        label={state.raw ? ui.formattedLabel : ui.rawLabel}
        onPress={() => page.toggleRaw()}
      />
    </div>
  );
}

function Result({ stored }: { readonly stored: Stored }): ReactElement {
  const { config, theme } = useEnvironment();
  const command = commandOf(stored);
  if (command !== undefined) {
    return (
      <CommandResult
        result={{
          ...command,
          command: maskForDisplay(command.command, config),
          stdout: maskForDisplay(command.stdout, config),
          stderr: maskForDisplay(command.stderr, config),
        }}
      />
    );
  }
  const change = diffOf(stored.result);
  if (change !== undefined) {
    return (
      <div className="flex flex-col">
        <div className="flex flex-row gap-1">
          <span className="text-success">{`+${change.added}`}</span>
          <span className="text-danger">{`-${change.removed}`}</span>
        </div>
        <DiffBody diff={maskPatchForDisplay(change.diff, fileOf(stored), config)} />
      </div>
    );
  }
  const masked = maskResultForDisplay(JSON.stringify(stored.result), config);
  const value: unknown = JSON.parse(masked);
  return typeof value === "object" && value !== null ? (
    <StructuredResult value={value} />
  ) : (
    <span className={`text-ink break-words ${theme.typography.mono}`}>{masked}</span>
  );
}

/** The request as labelled rows with the runtime's ids behind Details, then the result as its card. */
export function StoredBody({ page, stored }: Props): ReactElement {
  const { config, theme } = useEnvironment();
  const ui = config.originals;
  const { gap } = theme.spacing[config.density];
  const details = useStore(page.state, (s) => s.details);
  const rows = operationRows(stored.operation, ui.valueChars);
  const visible = rows.filter((row) => details || !row.detail);
  const hidden = rows.some((row) => row.detail);
  const labelWidth = Math.min(32, Math.max(8, ...visible.map((row) => row.label.length + 1)));
  return (
    <div className={`flex flex-col ${gap}`}>
      <span className={`${theme.typography.strong} text-subtle`}>{ui.operationLabel}</span>
      <div className="flex flex-col">
        {visible.map((row) => (
          <div key={row.label} className="flex flex-row gap-1">
            <span className={`shrink-0 text-subtle w-[${labelWidth}rem]`}>{row.label}</span>
            <span
              className={`flex-1 min-w-0 break-words ${theme.typography.mono} ${row.detail ? "text-subtle" : "text-ink"}`}
            >
              {maskForDisplay(row.value, config)}
            </span>
          </div>
        ))}
      </div>
      {hidden && (
        <div className="flex flex-row">
          <Button
            size="compact"
            variant="quiet"
            refocus
            label={details ? ui.hideDetailsLabel : ui.detailsLabel}
            onPress={() => page.toggleDetails()}
          />
        </div>
      )}
      <span className={`${theme.typography.strong} text-subtle`}>{ui.resultLabel}</span>
      <Result stored={stored} />
    </div>
  );
}
