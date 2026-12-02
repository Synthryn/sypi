import type { ReactElement, ReactNode } from "react";
import { TextArea } from "sytui";
import { idle } from "../../state/setup-phase.ts";
import { useStore } from "../../state/store.ts";
import { graphemes } from "../../text/graphemes.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Card, Field, Row } from "../extensions/kit.tsx";
import { SheetPage } from "../sheet-page.tsx";
import { editMasked } from "../mcp/model.ts";
import { directoryUrl, type ForgeSetup } from "./model.ts";
import { fill } from "../../text/template.ts";
import { fieldInk } from "../../ui/text-box.tsx";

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
            placeholder={
              setup.recipe === "git-host" ? labels.urlPlaceholder : labels.apiUrlPlaceholder
            }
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
            className={`flex-1 px-2 bg-canvas focus-within:ring-2 focus-within:ring-ring rounded-field`}
            style={{ height: "1rem" }}
          >
            <TextArea
              data-testid={"forge-token"}
              className={`h-full w-full ${fieldInk(mask.repeat(graphemes(state.form.token).length))}`}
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
        {state.offersDirectory &&
          state.form.directory &&
          directoryUrl(state.form) !== undefined && (
            <span className="text-warning break-words">
              {fill(labels.directoryNotice, {
                url: directoryUrl(state.form) ?? "",
              })}
            </span>
          )}
        <Row>
          {state.offersDirectory && (
            <Btn
              label={state.form.directory ? labels.directoryOn : labels.directoryOff}
              onClick={() => setup.patchForm({ directory: !state.form.directory })}
            />
          )}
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

/** The guided Git host setup as a full-screen sheet over the app. */
export function ForgeSetupSheet({ setup }: { readonly setup: ForgeSetup }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.forgeSetup;
  const open = useStore(setup.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label="Connect a Git host"
      title={setup.recipe === "git-host" ? labels.title : labels.apiTitle}
      closeLabel={labels.closeLabel}
      onClose={setup.close}
    >
      <Form setup={setup} />
    </SheetPage>
  );
}
