import type { ReactElement } from "react";
import { showForApproval } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { McpContextConfig } from "../../config/domains/mcp-context.ts";
import type { McpGrantDecision } from "../../runtime/mcp-context.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { offerFor, type ConsentState, type McpContext } from "./context.ts";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { Card, SectionHeader } from "../../ui/surfaces.tsx";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

const DECISIONS: readonly (readonly [McpGrantDecision, keyof McpContextConfig])[] = [
  ["allow-once", "onceLabel"],
  ["always-workspace", "workspaceLabel"],
  ["always-all", "allLabel"],
];

/** The exact operation the runtime waits on: shown whole, answered with the runtime's own choices. */
function Consent({
  context,
  consent,
}: {
  readonly context: McpContext;
  readonly consent: ConsentState;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcpContext;
  const ascii = config.appearance.ascii;
  const { consent: asked, offers, defaultId, confirming } = consent;
  const confirmed = confirming === undefined ? undefined : offerFor(consent, confirming);
  const { operation, target, serverId } = asked;
  // What the buttons may answer with: the exact operation, and the broad choice.
  const asking = (offers ?? []).filter(
    (offer) => offer.id === defaultId || offer === offerFor(consent, "always-all"),
  );
  const gate = useGrantGate(JSON.stringify([operation, target, serverId, asked.arguments, asking]));
  return (
    <Card compact>
      <GrantText gate={gate}>
        <SectionHeader title={labels.consentBanner} />
        <span className="text-ink break-words">
          {fill(labels.operationLine, {
            operation: showForApproval(operation),
            target: showForApproval(target),
            server: showForApproval(serverId),
          })}
        </span>
        <span className="text-subtle break-words">
          {showForApproval(JSON.stringify(asked.arguments) ?? "")}
        </span>
        {asking.map((offer) => (
          <span
            key={offer.id}
            className={`break-words ${offer.highRisk ? "text-warning" : "text-subtle"}`}
          >
            {`${offer.scope}${ascii ? " - " : " \u00b7 "}${offer.risk}`}
          </span>
        ))}
      </GrantText>
      <Row wrap>
        <Button
          size="compact"
          label={labels.denyLabel}
          onPress={() => void context.answer("deny")}
        />
        {DECISIONS.map(([decision, key]) => (
          <GrantButton
            size="compact"
            key={decision}
            rest={gate.rest}
            primary={decision === "allow-once"}
            label={
              confirming === decision && confirmed !== undefined
                ? fill(labels.confirmRisk, { risk: confirmed.risk })
                : String(labels[key])
            }
            disabled={offerFor(consent, decision) === undefined}
            onPress={() => gate.allow(() => void context.answer(decision))}
          />
        ))}
      </Row>
    </Card>
  );
}

function Browser({ context }: { readonly context: McpContext }): ReactElement {
  const { config } = useEnvironment();
  const labels = config.mcpContext;
  const state = useStore(context.state, (s) => s);
  const chosen = state.items.find((item) => item.reference === state.selected);
  return (
    <>
      <span className="text-subtle">{labels.untrustedBanner}</span>
      <Row wrap>
        <Button size="compact" label={labels.loadLabel} onPress={() => void context.load()} />
        {state.next !== undefined && (
          <Button
            size="compact"
            label={labels.nextLabel}
            onPress={() => void context.load(state.next)}
          />
        )}
        <Button
          size="compact"
          label={labels.storedLabel}
          onPress={() => void context.readStored()}
        />
      </Row>
      {state.items.map((item) => (
        <Row key={item.reference} wrap>
          <Button
            size="compact"
            variant={item.reference === state.selected ? "primary" : "secondary"}
            label={fill(item.family === "resource" ? labels.resourceLabel : labels.promptLabel, {
              name: item.name,
            })}
            className="max-w-full"
            onPress={() => context.select(item.reference)}
          />
        </Row>
      ))}
      {chosen?.family === "prompt" && (
        <Row wrap>
          <Field
            placeholder={labels.argumentsPlaceholder}
            value={state.args}
            onChange={context.setArgs}
          />
        </Row>
      )}
      {chosen !== undefined && (
        <Button
          size="compact"
          variant="primary"
          label={chosen.family === "resource" ? labels.readLabel : labels.getLabel}
          onPress={() => void context.retrieve()}
        />
      )}
    </>
  );
}

function Panel({ context }: { readonly context: McpContext }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.mcpContext;
  const state = useStore(context.state, (s) => s);
  return (
    <div className={`flex flex-col ${theme.spacing[config.density].gap}`}>
      <span className="text-subtle break-words">{state.status}</span>
      {state.consent === undefined ? (
        <Browser context={context} />
      ) : (
        <Consent context={context} consent={state.consent} />
      )}
      {state.stored !== undefined && (
        <Card compact>
          <span className="text-ink break-words">{state.stored.text}</span>
          <Button
            size="compact"
            label={labels.nextChunkLabel}
            onPress={() => void context.nextChunk()}
          />
        </Card>
      )}
    </div>
  );
}

export function McpContextSheet({
  context,
}: {
  readonly context: McpContext;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcpContext;
  const { open, serverId, pending } = useStore(context.state, (s) => s);
  if (!open) return null;
  return (
    <ModalSheet
      label="MCP context"
      title={serverId ?? ""}
      onClose={context.close}
      width={90}
      footer={
        <>
          {pending !== undefined && (
            <Button
              size="compact"
              label={labels.cancelLabel}
              onPress={() => void context.cancel()}
            />
          )}
          <Button
            size="compact"
            variant="primary"
            label={labels.backLabel}
            onPress={context.close}
          />
        </>
      }
    >
      <Panel context={context} />
    </ModalSheet>
  );
}
