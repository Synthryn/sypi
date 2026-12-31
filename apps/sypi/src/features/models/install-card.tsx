import type { ReactElement } from "react";
import type { AgentDisclosure, ProviderEntry } from "../../runtime/models.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { fill } from "../../text/template.ts";
import { FitScroll } from "../onboarding/fit-scroll.tsx";

const MIB = 1024 * 1024;

/**
 * What a provider's own agent program is, before it is downloaded: where from, how big, how it is
 * checked, where it lives and what it runs. Approving installs exactly this release; declining
 * downloads nothing.
 */
export function InstallCard({
  provider,
  disclosure,
  busy,
  approve,
  decline,
  error,
}: {
  readonly provider: ProviderEntry;
  readonly disclosure: AgentDisclosure;
  readonly busy: boolean;
  readonly approve: () => void;
  readonly decline: () => void;
  /** Why the runtime refused the last approval, shown beside the choice. */
  readonly error?: string | undefined;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const { gap } = theme.spacing[config.density];
  const gate = useGrantGate(JSON.stringify([provider.label, disclosure]));
  const rows: readonly (readonly [string, string])[] = [
    [text.installVersion, `${disclosure.version} (${disclosure.platform})`],
    [text.installSource, disclosure.sourceUrl],
    [
      text.installSize,
      disclosure.sizeBytes === null
        ? text.installUnknownSize
        : `${(disclosure.sizeBytes / MIB).toFixed(1)} MiB`,
    ],
    [text.installChecksum, disclosure.sha256],
    [text.installVerification, disclosure.verification],
    [text.installLocation, disclosure.location],
    [text.installRuns, disclosure.runs],
    [text.installLicense, disclosure.license],
  ];
  return (
    // What is installed scrolls inside a fixed sheet, the warnings first; the choice stays in view.
    <div className={`flex flex-col h-full min-h-0 ${gap}`}>
      <FitScroll>
        <GrantText gate={gate} className={gap}>
          <span className={`${theme.typography.strong} text-ink`}>
            {fill(text.installTitle, { provider: provider.label })}
          </span>
          <div className="flex flex-col">
            <span className="text-warning">{text.installBody}</span>
            <span className="text-warning">{disclosure.executes}</span>
          </div>
          <div className="flex flex-col">
            {rows.map(([label, value]) => (
              <span key={label} className={`text-ink break-words ${theme.typography.mono}`}>
                {`${label}: ${value}`}
              </span>
            ))}
          </div>
        </GrantText>
      </FitScroll>
      <div className={`flex flex-row ${gap}`}>
        <GrantButton
          testId="login-install-approve"
          rest={gate.rest}
          label={text.installApprove}
          onPress={busy ? () => undefined : () => gate.allow(approve)}
        />
        <Button
          testId="login-install-cancel"
          label={text.cancelButton}
          variant="cancel"
          iconOnly={false}
          onPress={decline}
        />
      </div>
      {busy && <span className="text-subtle">{text.working}</span>}
      {error !== undefined && <span className="text-danger">{error}</span>}
    </div>
  );
}
