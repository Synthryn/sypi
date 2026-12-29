import { useEffect, type ReactElement } from "react";
import { DESTINATION_METHODS } from "../../runtime/destinations.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { SheetPage } from "../sheet-page.tsx";
import { Button } from "../../ui/button.tsx";
import { Chip, Card } from "../../ui/surfaces.tsx";
import { EmptyState } from "../ui.tsx";
import type { Destinations } from "./model.ts";
import type { DestinationsConfig } from "../../config/domains/destinations.ts";
import { fill } from "../../text/template.ts";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

function Form({ destinations }: { readonly destinations: Destinations }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.destinations;
  const form = useStore(destinations.state, (s) => s.form);
  if (form === undefined) return null;
  const word = (on: boolean): string => (on ? labels.on : labels.off);
  const onSubmit = (): void => void destinations.save();
  return (
    <Card compact>
      {form.mode === "new" && (
        <Field
          autoFocus
          placeholder={labels.idPlaceholder}
          value={form.id}
          onChange={(id) => destinations.patchForm({ id })}
          onSubmit={onSubmit}
        />
      )}
      <Field
        autoFocus={form.mode === "edit"}
        placeholder={labels.urlPlaceholder}
        value={form.url}
        onChange={(url) => destinations.patchForm({ url })}
        onSubmit={onSubmit}
      />
      <Field
        placeholder={labels.credentialPlaceholder}
        value={form.credential}
        onChange={(credential) => destinations.patchForm({ credential })}
        onSubmit={onSubmit}
      />
      <Field
        placeholder={labels.maxResponsePlaceholder}
        value={form.maxResponseBytes}
        onChange={(maxResponseBytes) => destinations.patchForm({ maxResponseBytes })}
        onSubmit={onSubmit}
      />
      <Field
        placeholder={labels.maxFilePlaceholder}
        value={form.maxFileBytes}
        onChange={(maxFileBytes) => destinations.patchForm({ maxFileBytes })}
        onSubmit={onSubmit}
      />
      <Row wrap>
        <Button
          size="compact"
          label={fill(labels.methodLabel, { method: form.method })}
          onPress={() =>
            destinations.patchForm({
              method:
                DESTINATION_METHODS[
                  (DESTINATION_METHODS.indexOf(form.method) + 1) % DESTINATION_METHODS.length
                ] ?? "POST",
            })
          }
        />
        <Button
          size="compact"
          label={fill(labels.privateLabel, { state: word(form.allowPrivateAddresses) })}
          onPress={() =>
            destinations.patchForm({
              allowPrivateAddresses: !form.allowPrivateAddresses,
              ...(form.allowPrivateAddresses ? { loopbackDevelopment: false } : {}),
            })
          }
        />
        <Button
          size="compact"
          label={fill(labels.loopbackLabel, { state: word(form.loopbackDevelopment) })}
          onPress={() =>
            destinations.patchForm({
              loopbackDevelopment: !form.loopbackDevelopment,
              ...(form.loopbackDevelopment ? {} : { allowPrivateAddresses: true }),
            })
          }
        />
        <Button
          size="compact"
          label={fill(labels.prefixLabel, { state: word(form.urlPrefix) })}
          onPress={() => destinations.patchForm({ urlPrefix: !form.urlPrefix })}
        />
      </Row>
      <Row wrap>
        <Button
          size="compact"
          label={fill(labels.bodyLabel, { state: word(form.returnCredentialedResponseBody) })}
          onPress={() =>
            destinations.patchForm({
              returnCredentialedResponseBody: !form.returnCredentialedResponseBody,
            })
          }
        />
      </Row>
      {form.returnCredentialedResponseBody && (
        <span className="text-warning break-words">{labels.bodyRisk}</span>
      )}
      <Row wrap>
        <Button
          size="compact"
          variant="primary"
          label={labels.saveLabel}
          onPress={() => void destinations.save()}
        />
        {form.mode === "edit" && (
          <Button
            size="compact"
            variant="destructive"
            refocus
            label={labels.deleteLabel}
            onPress={() => void destinations.remove()}
          />
        )}
        <Button size="compact" label={labels.cancelLabel} onPress={destinations.cancelForm} />
      </Row>
    </Card>
  );
}

/** What a destination of this method is for, with an example; empty when the user cleared it. */
function sentence(labels: DestinationsConfig, method: string): string {
  switch (method) {
    case "GET":
      return labels.getLine;
    case "PATCH":
      return labels.patchLine;
    case "PUT":
      return labels.putLine;
    case "DELETE":
      return labels.deleteLine;
    default:
      return labels.postLine;
  }
}

/** The host-owned network destinations: each with its method and credential reference, and a form to change them. */
export function DestinationsManager({
  destinations,
  onClose,
}: {
  readonly destinations: Destinations;
  readonly onClose?: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.destinations;
  const state = useStore(destinations.state, (s) => s);
  useEffect(() => {
    void destinations.refresh();
  }, [destinations]);
  // The empty card carries the add button itself. It stays while the form is open, so the
  // focused button is not removed from under the keyboard.
  const none = state.destinations.length === 0;
  const empty = none && state.status === "ready";
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} ${onClose === undefined ? "" : "px-2"} py-1 ${theme.typography.body}`}
    >
      <Row wrap>
        {onClose === undefined && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {labels.title}
          </span>
        )}
        <div className="flex-1" />
        {state.form === undefined && !none && (
          <Button
            size="compact"
            autoFocus
            label={labels.addLabel}
            onPress={destinations.startAdd}
          />
        )}
      </Row>
      {labels.intro !== "" && <span className="text-subtle break-words">{labels.intro}</span>}
      {state.error !== undefined && (
        <span className="text-danger break-words">
          {fill(labels.failed, { reason: state.error })}
        </span>
      )}
      <Form destinations={destinations} />
      {empty && (
        <EmptyState
          title={labels.emptyLabel}
          text={labels.emptyHint}
          action={{ label: labels.addLabel, run: destinations.startAdd }}
        />
      )}
      {state.destinations.map((row) => (
        <Card compact key={row.id}>
          <Row wrap>
            <span className={`${theme.typography.strong} text-ink`}>{row.id}</span>
            <Chip text={row.method} />
            <div className="flex-1" />
            <Button
              size="compact"
              label={fill(labels.editLabel, { id: row.id })}
              onPress={() => destinations.startEdit(row.id)}
            />
          </Row>
          <span className="text-ink break-words">{row.url}</span>
          {sentence(labels, row.method) !== "" && (
            <span className="text-subtle break-words">{sentence(labels, row.method)}</span>
          )}
          <span className="text-subtle break-words">
            {row.credentialReference === null
              ? labels.noCredential
              : fill(labels.credentialLine, { reference: row.credentialReference })}
          </span>
          {labels.revisionLine !== "" && config.destinations.showRevision && (
            <span className="text-subtle">
              {fill(labels.revisionLine, { revision: row.revision })}
            </span>
          )}
        </Card>
      ))}
    </div>
  );
}

export function DestinationsSheet({
  destinations,
}: {
  readonly destinations: Destinations;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.destinations;
  const open = useStore(destinations.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label="Network destinations"
      title={labels.title}
      closeLabel={labels.closeLabel}
      onClose={destinations.close}
    >
      <DestinationsManager destinations={destinations} onClose={destinations.close} />
    </SheetPage>
  );
}
