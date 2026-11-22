import type { ReactElement } from "react";
import { Dialog, Modal, ModalOverlay } from "sytui";
import type { QuitConfig } from "../../config/domains/quit.ts";
import type { QuitChoice } from "../../runtime/quit.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { QuitControl } from "./model.ts";

const choiceText = (config: QuitConfig, choice: QuitChoice): string =>
  choice === null
    ? config.askLabel
    : choice === "continue"
      ? config.backgroundLabel
      : config.stopLabel;

/** What quitting does while work runs: the question, or the standing preference. */
export function QuitDialog({ control }: { readonly control: QuitControl }): ReactElement | null {
  const { theme, config } = useEnvironment();
  const ui = useStore(control.ui, (state) => state);
  if (ui.dialog === null) return null;
  const words = config.quit;
  const { gap } = theme.spacing[config.density];
  const button = (label: string, onClick: () => void, tone: string): ReactElement => (
    <button
      className={`px-2 ${theme.radius.control} ${tone}`}
      disabled={ui.pending}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const raised = "bg-raised text-ink";
  const quit = ui.dialog === "quit";
  return (
    <ModalOverlay isOpen onOpenChange={(open) => !open && control.cancel()}>
      <Modal className={`bg-surface ${theme.radius.dialog}`}>
        <Dialog
          aria-label={quit ? words.title : words.settingsTitle}
          className={`flex flex-col ${gap} p-2`}
        >
          {quit ? (
            <>
              <span className={`${theme.typography.title} text-ink`}>{words.title}</span>
              <span className="text-subtle">{words.body}</span>
              {button(
                words.backgroundLabel,
                () => void control.answer("continue"),
                "bg-accent text-on-accent",
              )}
              {button(
                words.stopLabel,
                () => void control.answer("stop"),
                "bg-danger-soft text-ink",
              )}
              {button(
                `${ui.remember ? words.markOn : words.markOff} ${words.rememberLabel}`,
                () => control.toggleRemember(),
                raised,
              )}
            </>
          ) : (
            <>
              <span className={`${theme.typography.title} text-ink`}>{words.settingsTitle}</span>
              <span className="text-subtle">
                {words.settingsSummary.replace("{choice}", choiceText(words, ui.choice))}
              </span>
              {([null, "continue", "stop"] as const).map((choice) => (
                <div key={choice ?? "ask"} className="flex flex-row">
                  {button(choiceText(words, choice), () => void control.prefer(choice), raised)}
                </div>
              ))}
            </>
          )}
          {button(
            quit ? words.cancelLabel : words.closeSettingsLabel,
            () => control.cancel(),
            raised,
          )}
          {ui.pending && <span className="text-subtle">{words.waiting}</span>}
          {ui.error !== "" && <span className="text-danger">{ui.error}</span>}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
