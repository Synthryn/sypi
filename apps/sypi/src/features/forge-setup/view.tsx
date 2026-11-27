import type { ReactElement, ReactNode } from "react";
import { Dialog, Modal, ModalOverlay, TextArea } from "sytui";
import { Opening } from "../ui.tsx";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, Row } from "../extensions/kit.tsx";
import { editMasked } from "../mcp/model.ts";
import type { ForgeSetup } from "./model.ts";

function Labeled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-subtle">{label}</span>
      {children}
    </div>
  );
}

function Form({ setup }: { readonly setup: ForgeSetup }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.forgeSetup;
  const state = useStore(setup.state, (s) => s);
  const mask = config.pluginCredentials.maskGlyph;
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} px-2 py-1 ${theme.typography.body}`}
    >
      <Row>
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {labels.title}
        </span>
        <div className="flex-1" />
        <Btn header label={labels.closeLabel} onClick={setup.close} />
      </Row>
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.error !== undefined && <span className="text-danger break-words">{state.error}</span>}
      {state.notice !== undefined && (
        <span className="text-success break-words">{state.notice}</span>
      )}
      <Card>
        <Labeled label={labels.urlLabel}>
          <Field
            autoFocus
            placeholder={labels.urlPlaceholder}
            value={state.form.url}
            onChange={(url) => setup.patchForm({ url })}
          />
        </Labeled>
        <Labeled label={labels.repositoryLabel}>
          <Field
            placeholder={labels.repositoryPlaceholder}
            value={state.form.repository}
            onChange={(repository) => setup.patchForm({ repository })}
          />
        </Labeled>
        <Labeled label={labels.numbersLabel}>
          <Field
            placeholder={labels.numbersPlaceholder}
            value={state.form.numbers}
            onChange={(numbers) => setup.patchForm({ numbers })}
          />
        </Labeled>
        <Labeled label={labels.tokenLabel}>
          <div
            className={`flex-1 px-2 bg-raised focus-within:ring-2 focus-within:ring-accent ${theme.radius.control}`}
            style={{ height: "1rem" }}
          >
            <TextArea
              className="h-full w-full text-ink"
              placeholder={labels.tokenPlaceholder}
              value={mask.repeat(graphemes(state.form.token).length)}
              onChange={(display) =>
                setup.patchForm({
                  token: editMasked(state.form.token, display.replaceAll("\n", ""), mask),
                })
              }
            />
          </div>
        </Labeled>
        <span className="text-subtle break-words">{labels.tokenRisk}</span>
        <Row>
          <Btn
            accent
            disabled={state.busy}
            label={labels.connectLabel}
            onClick={() => void setup.connect()}
          />
        </Row>
      </Card>
    </div>
  );
}

/** The guided Git host setup as a full-screen sheet over the app. */
export function ForgeSetupSheet({ setup }: { readonly setup: ForgeSetup }): ReactElement | null {
  const open = useStore(setup.state, (s) => s.open);
  if (!open) return null;
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && setup.close()}>
      <Modal className="w-full h-full bg-canvas">
        <Dialog
          aria-label="Connect a Git host"
          className="flex flex-col h-full w-full overflow-y-auto"
        >
          <Opening>
            <Form setup={setup} />
          </Opening>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
