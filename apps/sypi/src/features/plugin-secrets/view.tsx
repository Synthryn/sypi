import { useEffect, type ReactElement } from "react";
import { TextArea } from "sytui";
import type { PluginSecretRow } from "../../runtime/plugin-secrets.ts";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Row } from "../extensions/kit.tsx";
import { Chip } from "../plugin-views/grid.tsx";
import { EmptyState } from "../ui.tsx";
import { rowKey, type PluginSecrets } from "./model.ts";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";
import { Rounded } from "../../ui/rounded.tsx";

function SecretCard({
  secrets,
  row,
  primary,
}: {
  readonly secrets: PluginSecrets;
  readonly row: PluginSecretRow;
  /** Only a lone card commits with the accent: a list of them would be rows of accent buttons. */
  readonly primary: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginSecrets;
  const key = rowKey(row);
  const value = useStore(secrets.state, (s) => s.values[key] ?? "");
  const name = useStore(secrets.state, (s) => s.names[key] ?? "");
  const stored = row.keyed ? row.names : row.names.length > 0 ? [""] : [];
  return (
    <Card>
      <Row>
        <span className={`${theme.typography.strong} text-ink`}>
          {row.packageName} · {row.label}
        </span>
        {!row.keyed && (
          <Chip tone={stored.length > 0 ? "success" : "neutral"}>
            {stored.length > 0 ? labels.storedChip : labels.notSetChip}
          </Chip>
        )}
      </Row>
      {row.keyed &&
        stored.map((stored_) => (
          <Row key={stored_}>
            <span className="text-ink">{stored_}</span>
            <Chip tone="success">{labels.storedChip}</Chip>
            <Btn
              label={`${labels.clearLabel} ${stored_}`}
              onClick={() => void secrets.clear(key, stored_)}
            />
          </Row>
        ))}
      {row.keyed && (
        <Rounded {...FIELD} style={{ height: "3rem" }}>
          <TextArea
            data-testid={`plugin-secret-name-${key}`}
            aria-label={labels.namePlaceholder}
            className={`h-full w-full ${fieldInk(name)}`}
            placeholder={labels.namePlaceholder}
            value={name}
            onChange={(text) => secrets.editName(key, text.replaceAll("\n", ""))}
          />
        </Rounded>
      )}
      <Rounded {...FIELD} style={{ height: "3rem" }}>
        <TextArea
          data-testid={`plugin-secret-value-${key}`}
          aria-label={labels.valuePlaceholder}
          className={`h-full w-full ${fieldInk(labels.maskGlyph.repeat(graphemes(value).length))}`}
          placeholder={labels.valuePlaceholder}
          value={labels.maskGlyph.repeat(graphemes(value).length)}
          onChange={(display) => secrets.editValue(key, display.replaceAll(/[\r\n]/gu, ""))}
        />
      </Rounded>
      <Row>
        <Btn
          accent={primary}
          label={stored.length > 0 && !row.keyed ? labels.replaceLabel : labels.saveLabel}
          onClick={() => void secrets.save(key)}
        />
        {!row.keyed && stored.length > 0 && (
          <Btn label={labels.clearLabel} onClick={() => void secrets.clear(key, "")} />
        )}
      </Row>
    </Card>
  );
}

/** A masked field's well: three rows with graphics; on cells its half-block edges take the rows above and below. */
const FIELD = {
  fill: "bg-canvas",
  radius: "rounded-control",
  pad: "px-2",
  cellPad: "px-0",
} as const;

/** The secrets installed packages declare: a card per secret with a masked field; names listed, values never. */
export function PluginSecretsSection({
  secrets,
}: {
  readonly secrets: PluginSecrets;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginSecrets;
  const state = useStore(secrets.state, (s) => s);
  useEffect(() => {
    void secrets.refresh();
  }, [secrets]);
  // The empty state carries its own refresh action, so the header one would be a second copy.
  const empty = state.status === "ready" && state.rows.length === 0;
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap}`}>
      <Row>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {labels.title}
        </span>
        <div className="flex-1" />
        {!empty && (
          <Btn label={labels.refreshLabel} onClick={() => void secrets.refresh(labels.refreshed)} />
        )}
      </Row>
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.error !== undefined && (
        <span className="text-danger break-words">
          {fill(labels.failed, { reason: state.error })}
        </span>
      )}
      {state.notice !== undefined && <span className="text-success">{state.notice}</span>}
      {empty && (
        <EmptyState
          title={labels.emptyLabel}
          text={labels.emptyHint}
          action={{
            label: labels.refreshLabel,
            run: () => void secrets.refresh(labels.refreshed),
          }}
        />
      )}
      {state.rows.map((row) => (
        <SecretCard
          key={rowKey(row)}
          secrets={secrets}
          row={row}
          primary={state.rows.length === 1}
        />
      ))}
    </div>
  );
}
