import type { ReactElement, ReactNode } from "react";
import { TextArea } from "@synthryn/sytui";
import { idle } from "../../state/setup-phase.ts";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { editMasked } from "../mcp/model.ts";
import { SheetPage } from "../sheet-page.tsx";
import type { TrackerSetup } from "./model.ts";
import { FieldFrame, fieldInk } from "../../ui/text-box.tsx";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { Row } from "../../ui/layout.tsx";
import { Field } from "../../ui/fields.tsx";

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
      <Card compact className={gapY(1)}>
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
          <FieldFrame fill="bg-canvas" className="flex-1" style={{ height: "1rem" }}>
            <TextArea
              data-testid="tracker-key"
              className={() =>
                `h-full w-full ${fieldInk(mask.repeat(graphemes(state.form.key).length))}`
              }
              placeholder={labels.keyPlaceholder}
              value={mask.repeat(graphemes(state.form.key).length)}
              onChange={(display) =>
                setup.patchForm({
                  key: editMasked(state.form.key, display.replaceAll("\n", ""), mask),
                })
              }
            />
          </FieldFrame>
        </Labeled>
        <span className="text-subtle break-words">{labels.keyRisk}</span>
        <Row wrap>
          <Button
            size="compact"
            variant="primary"
            disabled={!idle(state.phase)}
            label={labels.connectLabel}
            onPress={() => void setup.connect()}
          />
        </Row>
      </Card>
    </div>
  );
}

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
