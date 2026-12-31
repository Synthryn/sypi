import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { GrantButton } from "../../ui/grant-button.tsx";
import { GrantText, useGrantGate } from "../../ui/grant-text.tsx";
import { fill } from "../../text/template.ts";
import { FitScroll } from "../onboarding/fit-scroll.tsx";

/** Asks before an endpoint on another machine is saved: every prompt goes there afterwards. */
export function HostCard({
  origin,
  busy,
  allow,
  decline,
}: {
  readonly origin: string;
  readonly busy: boolean;
  readonly allow: () => void;
  readonly decline: () => void;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const text = config.models;
  const { gap } = theme.spacing[config.density];
  const gate = useGrantGate(origin);
  return (
    <div className={`flex flex-col h-full min-h-0 ${gap}`}>
      <FitScroll>
        <GrantText gate={gate} className={gap}>
          <span className={`${theme.typography.strong} text-ink break-words`}>
            {fill(text.confirmTitle, { origin })}
          </span>
          <span className="text-warning">{text.confirmBody}</span>
        </GrantText>
      </FitScroll>
      <div className={`flex flex-row ${gap}`}>
        <GrantButton
          testId="login-allow"
          rest={gate.rest}
          label={text.confirmAllow}
          pending={busy}
          onPress={() => gate.allow(allow)}
        />
        <Button
          testId="login-decline"
          label={text.cancelButton}
          variant="cancel"
          iconOnly={false}
          onPress={decline}
        />
      </div>
    </div>
  );
}
