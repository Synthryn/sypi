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
    size: "regular" | "compact" = "regular",
    lead?: string,
  ): ReactElement => (
    <Button
      label={label}
      {...(lead === undefined ? {} : { lead })}
      variant={variant}
      size={size}
      iconOnly={false}
      disabled={ui.pending}
      autoFocus={autoFocus}
      className="w-full"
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
  return (
    <ModalSheet
      label={quit ? words.title : words.settingsTitle}
      title={quit ? words.title : words.settingsTitle}
      onClose={() => control.cancel()}
      width={words.dialogWidth}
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
            {button(words.backgroundLabel, () => void control.answer("continue"), "primary", true)}
            {button(words.stopLabel, () => void control.answer("stop"), "destructive")}
            {button(
              words.rememberLabel,
              () => control.toggleRemember(),
              "quiet",
              false,
              "compact",
              ui.remember ? words.markOn : words.markOff,
            )}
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
                  choice === ui.choice ? "primary" : "secondary",
                )}
              </div>
            ))}
          </>
        )}
        {button(
          quit ? words.cancelLabel : words.closeSettingsLabel,
          () => control.cancel(),
          "quiet",
          false,
          "compact",
        )}
      </div>
    </ModalSheet>
  );
}
