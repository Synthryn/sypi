import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { HarAttachment, HarIntake } from "./intake.ts";
import { Button } from "../../ui/button.tsx";
import { fill } from "../../text/template.ts";
import { Capped, LESS_ONE_CELL } from "../../ui/rounded.tsx";

const NONE: readonly HarAttachment[] = [];

/** The default of the `composer.attachments.har` slot: a chip for each HAR file of the next prompt. */
export function HarTray({
  client,
  intake,
}: {
  readonly client: ClientStore;
  readonly intake: HarIntake;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const sessionId = useStore(client, (state) => state.activeSessionId) ?? "";
  const hars = useStore(intake.drafts, (drafts) => drafts[sessionId]) ?? NONE;
  if (hars.length === 0) return null;
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row flex-wrap ${gap}`}>
      {hars.map((har) => (
        <Capped
          key={har.id}
          fill="bg-surface"
          radius="rounded-control"
          pad="px-1"
          capPad={LESS_ONE_CELL["px-1"] ?? "px-0"}
          className={`flex flex-row items-center ${gap}`}
        >
          <span className="text-subtle">
            {fill(config.har.chip, { name: har.name, path: har.path })}
          </span>
          <Button
            label={config.har.chipRemove}
            variant="quiet"
            size="compact"
            iconOnly={false}
            className="text-accent"
            onPress={() => intake.remove(sessionId, har.id)}
          />
        </Capped>
      ))}
    </div>
  );
}
