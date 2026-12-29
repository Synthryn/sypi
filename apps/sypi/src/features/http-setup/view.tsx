import type { ReactElement, ReactNode } from "react";
import { idle } from "../../state/setup-phase.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { editMasked, maskText } from "../mcp/model.ts";
import { SheetPage } from "../sheet-page.tsx";
import { keyOf, type HttpSetup } from "./model.ts";
import { fill } from "../../text/template.ts";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { gapY } from "../../ui/space.ts";
import { Field } from "../../ui/fields.tsx";

/** Columns of the window the sheet, the form and its card take beside a field. */
const FIELD_RESERVE = 12;

function Labeled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  const { theme } = useEnvironment();
  return (
    <div className="flex flex-col">
      <span className={theme.typography.footnote}>{label}</span>
      {children}
    </div>
  );
}

/** The form's buttons: one row on a wide window, full-width rows (the commit last) on a phone, never a lone wrapped button. */
function Actions({ children }: { readonly children: ReactNode }): ReactElement {
  const { config, theme } = useEnvironment();
  const { touch } = useMetrics();
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex ${touch ? "flex-col" : "flex-row flex-wrap items-center"} ${gap}`}>
      {children}
    </div>
  );
}

function Form({ setup }: { readonly setup: HttpSetup }): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.httpSetup;
  const state = useStore(setup.state, (s) => s);
  const mask = config.pluginCredentials.maskGlyph;
  const target = state.targets.find((t) => keyOf(t) === state.target);
  // Stacked on a phone, each answer is one equal-width tap target.
  const wide = useMetrics().touch ? "w-full" : "";
  return (
    <div
      className={`flex flex-col ${theme.spacing[config.density].gap} px-2 py-1 ${theme.typography.body}`}
    >
      <span className="text-subtle break-words">{labels.intro}</span>
      {state.phase.kind === "loading" && (
        <span className="text-subtle break-words">{labels.loading}</span>
      )}
      {state.phase.kind === "failed" && (
        <div className="bg-danger-soft rounded-control px-2">
          <span className="text-danger break-words">{state.phase.reason}</span>
        </div>
      )}
      {state.phase.kind === "done" && (
        <span className="text-success break-words">{state.phase.notice}</span>
      )}
      <Card className={gapY(1)}>
        <Labeled label={labels.urlLabel}>
          <Field
            reserve={FIELD_RESERVE}
            autoFocus
            placeholder={labels.urlPlaceholder}
            value={state.form.url}
            onChange={(url) => setup.patchForm({ url })}
          />
        </Labeled>
        <Labeled label={labels.nameLabel}>
          <Field
            reserve={FIELD_RESERVE}
            placeholder={labels.namePlaceholder}
            value={state.form.name}
            onChange={(name) => setup.patchForm({ name })}
          />
        </Labeled>
        {state.form.scheme === "basic" && (
          <Labeled label={labels.userLabel}>
            <Field
              reserve={FIELD_RESERVE}
              placeholder={labels.userPlaceholder}
              value={state.form.username}
              onChange={(username) => setup.patchForm({ username })}
            />
          </Labeled>
        )}
        <Labeled label={labels.tokenLabel}>
          <Field
            reserve={FIELD_RESERVE}
            placeholder={labels.tokenPlaceholder}
            value={maskText(state.form.token, mask)}
            onChange={(display) =>
              setup.patchForm({ token: editMasked(state.form.token, display, mask) })
            }
          />
        </Labeled>
        <span className="text-subtle break-words">{labels.tokenRisk}</span>
        <Actions>
          {state.targets.length > 1 && (
            <Button
              size="compact"
              className={wide}
              label={
                target === undefined
                  ? labels.chooseTarget
                  : fill(labels.targetLabel, { name: target.name })
              }
              onPress={setup.nextTarget}
            />
          )}
          <Button
            size="compact"
            className={wide}
            label={fill(labels.schemeLabel, { scheme: state.form.scheme })}
            onPress={setup.nextScheme}
          />
          <Button
            size="compact"
            variant="primary"
            className={wide}
            disabled={!idle(state.phase)}
            label={labels.connectLabel}
            onPress={() => void setup.connect()}
          />
        </Actions>
      </Card>
    </div>
  );
}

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
