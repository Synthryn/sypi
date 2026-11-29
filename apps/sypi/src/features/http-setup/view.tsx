import type { ReactElement, ReactNode } from "react";
import { TextArea } from "sytui";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, Row, fill } from "../extensions/kit.tsx";
import { editMasked } from "../mcp/model.ts";
import { SheetPage } from "../sheet-page.tsx";
import type { HttpSetup } from "./model.ts";

function Labeled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex flex-col">
      <span className="text-subtle">{label}</span>
      {children}
    </div>
  );
}

function Form({ setup }: { readonly setup: HttpSetup }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.httpSetup;
  const state = useStore(setup.state, (s) => s);
  const mask = config.pluginCredentials.maskGlyph;
  const target = state.targets.find((t) => `${t.origin} ${t.id}` === state.target);
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} px-2 py-1 ${theme.typography.body}`}
    >
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.error !== undefined && <span className="text-danger break-words">{state.error}</span>}
      {state.notice !== undefined && (
        <span className="text-success break-words">{state.notice}</span>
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
        <Labeled label={labels.nameLabel}>
          <Field
            placeholder={labels.namePlaceholder}
            value={state.form.name}
            onChange={(name) => setup.patchForm({ name })}
          />
        </Labeled>
        {state.form.scheme === "basic" && (
          <Labeled label={labels.userLabel}>
            <Field
              placeholder={labels.userPlaceholder}
              value={state.form.username}
              onChange={(username) => setup.patchForm({ username })}
            />
          </Labeled>
        )}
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
          {state.targets.length > 1 && (
            <Btn
              label={
                target === undefined
                  ? labels.chooseTarget
                  : fill(labels.targetLabel, { name: target.name })
              }
              onClick={setup.nextTarget}
            />
          )}
          <Btn
            label={fill(labels.schemeLabel, { scheme: state.form.scheme })}
            onClick={setup.nextScheme}
          />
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

/** The guided HTTP API setup as a full-screen sheet over the app. */
export function HttpSetupSheet({ setup }: { readonly setup: HttpSetup }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.httpSetup;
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
