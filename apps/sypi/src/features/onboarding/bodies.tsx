import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { describeSelector } from "../grants/describe.ts";
import type { Flow } from "./flow.ts";
import type { OnboardingPage } from "./page.ts";
import { Btn, Panel } from "./parts.tsx";
import { fill } from "../../text/template.ts";

/** What the starter asked for, what is granted now, and the button that confirms it. */
export function GrantsBody({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const granted = flow.grants ?? [];
  return (
    <>
      {flow.created === undefined ? (
        <span className="text-ink">{text["grantsNoStarter"]}</span>
      ) : (
        <Panel heading={fill(text["grantsStarter"] ?? "", { starter: flow.created.offer.starter })}>
          <span className="text-subtle">{text["grantsRequested"]}</span>
          {flow.created.offer.selectors.map((selector) => (
            <span key={JSON.stringify(selector)} className="text-ink break-words">
              {describeSelector(selector, config.grants)}
            </span>
          ))}
          <span className="text-warning break-words">
            {fill(text["grantsRisk"] ?? "", { risk: flow.created.offer.risk })}
          </span>
          {!flow.confirmed && (
            <div className="flex flex-row">
              <Btn
                testId="onboarding-grants-confirm"
                variant="primary"
                label={text["grantsConfirm"] ?? ""}
                onPress={() => void page.confirmStarter()}
              />
            </div>
          )}
        </Panel>
      )}
      <Panel heading={text["grantsEffective"]}>
        {granted.length === 0 && <span className="text-ink">{text["grantsNone"]}</span>}
        {granted.map((grant) => (
          <span key={grant.id} className="text-ink break-words">
            {describeSelector(grant.selector, config.grants)}
          </span>
        ))}
      </Panel>
    </>
  );
}

/** The preview of a profile import: what is taken, what is left, and the buttons that decide. */
export function ImportPreview({
  page,
  flow,
}: {
  readonly page: OnboardingPage;
  readonly flow: Flow;
}): ReactElement | null {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  if (flow.preview === undefined) return null;
  const sections = [
    ["importTaken", flow.preview.mapped],
    ["importLeft", flow.preview.unsupported],
    ["importSecrets", flow.preview.secretReferences],
    ["importServers", flow.preview.servers.map((server) => server.id)],
  ] as const;
  return (
    <>
      <span className="text-success">{text["importNothing"]}</span>
      {sections.map(([heading, items]) =>
        items.length === 0 ? null : (
          <Panel key={heading} heading={text[heading]}>
            {items.map((item) => (
              <span key={item} className="text-ink break-words">
                {item}
              </span>
            ))}
          </Panel>
        ),
      )}
      <div className="flex flex-row gap-2">
        <Btn
          testId="onboarding-import-confirm"
          variant="primary"
          label={text["importConfirm"] ?? ""}
          onPress={() => void page.confirmImport()}
        />
        <Btn
          testId="onboarding-import-cancel"
          label={text["importCancel"] ?? ""}
          onPress={() => page.cancelImport()}
        />
      </div>
    </>
  );
}
