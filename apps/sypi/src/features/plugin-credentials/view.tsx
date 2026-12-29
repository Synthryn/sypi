import { useEffect, type ReactElement } from "react";
import { TextArea } from "@synthryn/sytui";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Chip } from "../plugin-views/grid.tsx";
import { SheetPage } from "../sheet-page.tsx";
import { EmptyState } from "../ui.tsx";
import type { Credentials, Reference } from "./model.ts";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";

function TokenRow({
  credentials,
  row,
  autoFocus,
  primary,
}: {
  readonly credentials: Credentials;
  readonly row: Reference;
  /** The first row of a sheet has the focus when it opens. */
  readonly autoFocus: boolean;
  /** Only a lone card commits with the accent. */
  readonly primary: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginCredentials;
  const draft = useStore(credentials.state, (s) => s.drafts[row.reference] ?? "");
  const scheme = useStore(
    credentials.state,
    (s) => s.schemes[row.reference] ?? labels.defaultScheme,
  );
  return (
    <Card compact>
      <Row wrap>
        <span className={`${theme.typography.strong} text-ink`}>{row.reference}</span>
        {row.stored !== undefined && (
          <Chip tone={row.stored ? "success" : "neutral"}>
            {row.stored ? labels.storedChip : labels.notSetChip}
          </Chip>
        )}
      </Row>
      <span className="text-subtle break-words">
        {fill(labels.usedBy, { destinations: row.destinations.join(", ") })}
      </span>
      <div style={{ height: "3rem" }} className="bg-canvas rounded-control px-2">
        <TextArea
          data-testid="plugin-credential"
          autoFocus={autoFocus}
          className={() =>
            `h-full w-full ${fieldInk(labels.maskGlyph.repeat(graphemes(draft).length))}`
          }
          placeholder={labels.placeholder}
          value={labels.maskGlyph.repeat(graphemes(draft).length)}
          onChange={(display) => credentials.edit(row.reference, display.replaceAll("\n", ""))}
        />
      </div>
      <Row wrap>
        <Button
          size="compact"
          variant={primary ? "primary" : "secondary"}
          label={row.stored === true ? labels.replaceLabel : labels.saveLabel}
          onPress={() => void credentials.save(row.reference)}
        />
        <Button
          size="compact"
          label={fill(labels.schemeLabel, { scheme })}
          onPress={() => credentials.toggleScheme(row.reference)}
        />
        {row.stored === true && (
          <Button
            size="compact"
            label={labels.clearLabel}
            onPress={() => void credentials.clear(row.reference)}
          />
        )}
      </Row>
    </Card>
  );
}

/** The tokens network destinations ask for: a card per credential reference with a masked field. */
export function PluginCredentials({
  credentials,
  onClose,
}: {
  readonly credentials: Credentials;
  readonly onClose?: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginCredentials;
  const state = useStore(credentials.state, (s) => s);
  useEffect(() => {
    void credentials.refresh();
  }, [credentials]);
  // The empty state carries its own refresh action, so the header one would be a second copy.
  const empty = state.status === "ready" && state.references.length === 0;
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} ${onClose === undefined ? "" : "px-2"}`}
    >
      <Row wrap>
        {onClose === undefined && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {labels.title}
          </span>
        )}
        <div className="flex-1" />
        {!empty && (
          <Button
            size="compact"
            label={labels.refreshLabel}
            onPress={() => void credentials.refresh(labels.refreshed)}
          />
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
            run: () => void credentials.refresh(labels.refreshed),
          }}
        />
      )}
      {state.references.map((row, at) => (
        <TokenRow
          key={row.reference}
          credentials={credentials}
          row={row}
          autoFocus={onClose !== undefined && at === 0}
          primary={state.references.length === 1}
        />
      ))}
    </div>
  );
}

/** The tokens as a full-screen sheet over the app (palette action `plugin-credentials.open`). */
export function PluginCredentialsSheet({
  credentials,
}: {
  readonly credentials: Credentials;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.pluginCredentials;
  const open = useStore(credentials.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label="Plugin tokens"
      title={labels.title}
      closeLabel={labels.closeLabel}
      onClose={credentials.close}
    >
      <PluginCredentials credentials={credentials} onClose={credentials.close} />
    </SheetPage>
  );
}
