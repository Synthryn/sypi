import type { ReactElement } from "react";
import type { QuitConfig } from "../../config/domains/quit.ts";
import type { QuitChoice } from "../../runtime/quit.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button, type ButtonVariant } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import type { QuitControl } from "./model.ts";

const choiceText = (config: QuitConfig, choice: QuitChoice): string =>
  choice === null
    ? config.askLabel
    : choice === "continue"
      ? config.backgroundLabel
      : config.stopLabel;

/** What quitting does while work runs: the question, or the standing preference. */
export function QuitDialog({ control }: { readonly control: QuitControl }): ReactElement | null {
  const { config } = useEnvironment();
  const ui = useStore(control.ui, (state) => state);
  if (ui.dialog === null) return null;
  const words = config.quit;
  const button = (
    label: string,
    onPress: () => void,
    variant: ButtonVariant,
    autoFocus = false,
    lead?: string,
  ): ReactElement => (
    <Button
      label={label}
      {...(lead === undefined ? {} : { lead })}
      variant={variant}
      size="regular"
      iconOnly={false}
      disabled={ui.pending}
      autoFocus={autoFocus}
      onPress={onPress}
    />
  );
  const status = (
    <>
      {ui.pending && <span className="text-subtle">{words.waiting}</span>}
      {ui.error !== "" && <span className="text-danger">{ui.error}</span>}
    </>
  );
  const quit = ui.dialog === "quit";
  const title = quit ? words.title : words.settingsTitle;
  return (
    <ModalSheet
      label={title}
      title={title}
      onClose={() => control.cancel()}
      width={words.dialogWidth}
      alone
      footer={
        quit ? (
          <>
            {button(words.cancelLabel, () => control.cancel(), "quiet")}
            {button(words.stopLabel, () => void control.answer("stop"), "secondary")}
            {button(words.backgroundLabel, () => void control.answer("continue"), "primary", true)}
          </>
        ) : (
          button(words.closeSettingsLabel, () => control.cancel(), "primary", true)
        )
      }
    >
      <div className="flex flex-col gap-1">
        {quit ? (
          <>
            <span className="text-subtle">{words.body}</span>
            {ui.approvalWaitMinutes !== null && (
              <span className="text-subtle">
                {(ui.approvalWaitMinutes === 0
                  ? words.approvalForever
                  : words.approvalWait
                ).replace("{minutes}", String(ui.approvalWaitMinutes))}
              </span>
            )}
            {status}
            <div className="flex flex-row">
              {button(
                words.rememberLabel,
                () => control.toggleRemember(),
                "quiet",
                false,
                ui.remember ? words.markOn : words.markOff,
              )}
            </div>
          </>
        ) : (
          <>
            <span className="text-subtle">
              {words.settingsSummary.replace("{choice}", choiceText(words, ui.choice))}
            </span>
            {status}
            {([null, "continue", "stop"] as const).map((choice) => (
              <div key={choice ?? "ask"} className="flex flex-col">
                {button(
                  choiceText(words, choice),
                  () => void control.prefer(choice),
                  "secondary",
                  false,
                  choice === ui.choice ? words.markOn : words.markOff,
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </ModalSheet>
  );
}
