import type { ReactElement } from "react";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useTranscriptLayout } from "../../ui/transcript-layout.ts";
import { pillText } from "./jump.ts";
import { GUTTER_RIGHT } from "./message.tsx";

/**
 * A row of its own under the feed, ending where the reply's text does: floating over the feed it
 * hid the end of a line. The primary fill alone: a shadow draws as a dark bar under it on cells.
 */
export function JumpPill({
  unread,
  onPress,
}: {
  readonly unread: number;
  readonly onPress: () => void;
}): ReactElement {
  const { config } = useEnvironment();
  const { gutter } = useTranscriptLayout();
  return (
    <div className={`flex flex-row justify-end shrink-0 ${GUTTER_RIGHT[gutter] ?? ""}`}>
      <Button
        testId="transcript-jump"
        variant="primary"
        size="compact"
        icon="chevronDown"
        iconOnly={false}
        className="shrink-0"
        label={pillText(config.transcript.jumpLabel, unread)}
        onPress={onPress}
      />
    </div>
  );
}
