import { useEffect, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay, TextArea } from "sytui";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, fill, Row } from "../extensions/kit.tsx";
import { Chip } from "../plugin-views/grid.tsx";
import { Opening } from "../ui.tsx";
import type { Credentials, Reference } from "./model.ts";

function TokenRow({
  credentials,
  row,
  autoFocus,
}: {
  readonly credentials: Credentials;
  readonly row: Reference;
  /** The first row of a sheet has the focus when it opens. */
  readonly autoFocus: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.pluginCredentials;
  const draft = useStore(credentials.state, (s) => s.drafts[row.reference] ?? "");
  const scheme = useStore(
    credentials.state,
    (s) => s.schemes[row.reference] ?? labels.defaultScheme,
  );
  return (
    <Card>
      <Row>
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
      <div
        className={`border border-border bg-raised px-2 ${theme.radius.control}`}
        style={{ height: "3rem" }}
      >
        <TextArea
          autoFocus={autoFocus}
          className="h-full w-full text-ink"
          placeholder={labels.placeholder}
          value={labels.maskGlyph.repeat(graphemes(draft).length)}
          onChange={(display) => credentials.edit(row.reference, display.replaceAll("\n", ""))}
        />
      </div>
      <Row>
        <Btn
          accent
          label={row.stored === true ? labels.replaceLabel : labels.saveLabel}
          onClick={() => void credentials.save(row.reference)}
        />
        <Btn
          label={fill(labels.schemeLabel, { scheme })}
          onClick={() => credentials.toggleScheme(row.reference)}
        />
        {row.stored === true && (
          <Btn label={labels.clearLabel} onClick={() => void credentials.clear(row.reference)} />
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
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap} px-2`}>
      <Row>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {labels.title}
        </span>
        <div className="flex-1" />
        <Btn header label={labels.refreshLabel} onClick={() => void credentials.refresh()} />
        {onClose !== undefined && <Btn header label={labels.closeLabel} onClick={onClose} />}
      </Row>
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.error !== undefined && (
        <span className="text-danger break-words">
          {fill(labels.failed, { reason: state.error })}
        </span>
      )}
      {state.notice !== undefined && <span className="text-success">{state.notice}</span>}
      {state.status === "ready" && state.references.length === 0 && (
        <span className="text-subtle">{labels.emptyLabel}</span>
      )}
      {state.references.map((row, at) => (
        <TokenRow
          key={row.reference}
          credentials={credentials}
          row={row}
          autoFocus={onClose !== undefined && at === 0}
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
  const open = useStore(credentials.state, (s) => s.open);
  if (!open) return null;
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && credentials.close()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog aria-label="Plugin tokens" className="flex flex-col h-full w-full overflow-y-auto">
          <Opening>
            <PluginCredentials credentials={credentials} onClose={credentials.close} />
          </Opening>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
