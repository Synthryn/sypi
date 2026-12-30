import type { ReactElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import { escapeTaken } from "../../ui/modals-open.ts";
import { TextBox } from "../../ui/text-box.tsx";
import type { Approvals } from "./model.ts";

/** The field where a person says what to do instead of the command they denied. */
export function DenyNote({
  settings,
  text,
  approvals,
}: {
  readonly settings: SypiConfig["approvals"];
  readonly text: string;
  readonly approvals: Pick<Approvals, "setNote" | "sendNote" | "cancelNote">;
}): ReactElement {
  return (
    <TextBox
      label={settings.denyNote}
      testId="approval-deny-note"
      value={text}
      placeholder={settings.denyNotePlaceholder}
      autoFocus
      onChange={approvals.setNote}
      onSubmit={() => void approvals.sendNote()}
      onEscape={() => {
        approvals.cancelNote();
        escapeTaken();
      }}
    />
  );
}
