import type { ReactElement } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";
import type { McpContextConfig } from "../../config/domains/mcp-context.ts";
import type { McpGrantDecision } from "../../runtime/mcp-context.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, fill, Heading, Row } from "../extensions/kit.tsx";
import { offerFor, type ConsentState, type McpContext } from "./context.ts";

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
  const { consent: asked, offers, defaultId, confirming } = consent;
  const offer = offers?.find((candidate) => candidate.id === defaultId);
  const confirmed = confirming === undefined ? undefined : offerFor(consent, confirming);
  return (
    <Card>
      <Heading>{labels.consentBanner}</Heading>
      <span className="text-ink break-words">
        {fill(labels.operationLine, {
          operation: asked.operation,
          target: asked.target,
          server: asked.serverId,
        })}
      </span>
      <span className="text-subtle break-words">{JSON.stringify(asked.arguments)}</span>
      {offer !== undefined && (
        <span className={offer.highRisk ? "text-warning" : "text-subtle"}>
          {`${offer.scope} · ${offer.risk}`}
        </span>
      )}
      <Row>
        <Btn label={labels.denyLabel} onClick={() => void context.answer("deny")} />
        {DECISIONS.map(([decision, key]) => (
          <Btn
            key={decision}
            accent={decision === "allow-once"}
            label={
              confirming === decision && confirmed !== undefined
                ? fill(labels.confirmRisk, { risk: confirmed.risk })
                : String(labels[key])
            }
            disabled={offerFor(consent, decision) === undefined}
            onClick={() => void context.answer(decision)}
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
      <Row>
        <Btn label={labels.loadLabel} onClick={() => void context.load()} />
        {state.next !== undefined && (
          <Btn label={labels.nextLabel} onClick={() => void context.load(state.next)} />
        )}
        <Btn label={labels.storedLabel} onClick={() => void context.readStored()} />
      </Row>
      {state.items.map((item) => (
        <Row key={item.reference}>
          <Btn
            accent={item.reference === state.selected}
            label={fill(item.family === "resource" ? labels.resourceLabel : labels.promptLabel, {
              name: item.name,
            })}
            onClick={() => context.select(item.reference)}
          />
        </Row>
      ))}
      {chosen?.family === "prompt" && (
        <Row>
          <Field
            placeholder={labels.argumentsPlaceholder}
            value={state.args}
            onChange={context.setArgs}
          />
        </Row>
      )}
      {chosen !== undefined && (
        <Btn
          accent
          label={chosen.family === "resource" ? labels.readLabel : labels.getLabel}
          onClick={() => void context.retrieve()}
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
    <div className={`flex flex-col ${theme.spacing[config.density].gap} px-2`}>
      <Row>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {state.serverId}
        </span>
        <div className="flex-1" />
        {state.pending !== undefined && (
          <Btn label={labels.cancelLabel} onClick={() => void context.cancel()} />
        )}
        <Btn label={labels.backLabel} onClick={context.close} />
      </Row>
      <span className="text-subtle break-words">{state.status}</span>
      {state.consent === undefined ? (
        <Browser context={context} />
      ) : (
        <Consent context={context} consent={state.consent} />
      )}
      {state.stored !== undefined && (
        <Card>
          <span className="text-ink break-words">{state.stored.text}</span>
          <Btn label={labels.nextChunkLabel} onClick={() => void context.nextChunk()} />
        </Card>
      )}
    </div>
  );
}

/** The context view of one MCP server, over the app, behind the server's Browse button. */
export function McpContextSheet({
  context,
}: {
  readonly context: McpContext;
}): ReactElement | null {
  const open = useStore(context.state, (s) => s.open);
  if (!open) return null;
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && context.close()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog aria-label="MCP context" className="flex flex-col h-full w-full overflow-y-auto">
          <Panel context={context} />
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
