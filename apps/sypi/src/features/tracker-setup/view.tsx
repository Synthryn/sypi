import type { ReactElement, ReactNode } from "react";
import { TextArea } from "sytui";
import { idle } from "../../state/setup-phase.ts";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, Row } from "../extensions/kit.tsx";
import { editMasked } from "../mcp/model.ts";
import { SheetPage } from "../sheet-page.tsx";
import type { TrackerSetup } from "./model.ts";
import { fieldInk } from "../../ui/text-box.tsx";

function Labeled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-subtle">{label}</span>
      {children}
    </div>
  );
}

function Form({ setup }: { readonly setup: TrackerSetup }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.trackerSetup;
  const state = useStore(setup.state, (s) => s);
  const mask = config.pluginCredentials.maskGlyph;
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} px-2 py-1 ${theme.typography.body}`}
    >
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.phase.kind === "loading" && (
        <span className="text-subtle break-words">{labels.loading}</span>
      )}
      {state.phase.kind === "failed" && (
        <span className="text-danger break-words">{state.phase.reason}</span>
      )}
      {state.phase.kind === "done" && (
        <span className="text-success break-words">{state.phase.notice}</span>
      )}
      <Card spaced>
        <Labeled label={labels.urlLabel}>
          <Field
            autoFocus
            placeholder={labels.urlPlaceholder}
            value={state.form.url}
            onChange={(url) => setup.patchForm({ url })}
          />
        </Labeled>
        <Labeled label={labels.workspaceLabel}>
          <Field
            placeholder={labels.workspacePlaceholder}
            value={state.form.workspace}
            onChange={(workspace) => setup.patchForm({ workspace })}
          />
        </Labeled>
        <Labeled label={labels.keyLabel}>
          <div
            className={`flex-1 px-2 bg-canvas focus-within:ring-2 focus-within:ring-ring rounded-field`}
            style={{ height: "1rem" }}
          >
            <TextArea
              data-testid={"tracker-key"}
              className={`h-full w-full ${fieldInk(mask.repeat(graphemes(state.form.key).length))}`}
              placeholder={labels.keyPlaceholder}
              value={mask.repeat(graphemes(state.form.key).length)}
              onChange={(display) =>
                setup.patchForm({
                  key: editMasked(state.form.key, display.replaceAll("\n", ""), mask),
                })
              }
            />
          </div>
        </Labeled>
        <span className="text-subtle break-words">{labels.keyRisk}</span>
        <Row>
          <Btn
            accent
            disabled={!idle(state.phase)}
            label={labels.connectLabel}
            onClick={() => void setup.connect()}
          />
        </Row>
      </Card>
    </div>
  );
}

/** The guided work tracker setup as a full-screen sheet over the app. */
export function TrackerSetupSheet({
  setup,
}: {
  readonly setup: TrackerSetup;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.trackerSetup;
  const open = useStore(setup.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label={labels.title}
      title={labels.title}
      closeLabel={labels.closeLabel}
      onClose={setup.close}
    >
      <Form setup={setup} />
    </SheetPage>
  );
}
