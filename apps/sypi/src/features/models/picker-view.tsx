import { useMemo, type ReactElement } from "react";
import { CommandPalette, Dialog, Modal, ModalOverlay } from "sytui";
import { useNarrow } from "../../shell/responsive.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { destinationName, levelSources, pickerSources } from "./model.ts";
import { LIST_CLASSES } from "../palette/classes.ts";
import { fill } from "../session-commands/model.ts";

import type { Picker } from "./picker.ts";

const modalClass = (cells: number): string =>
  `flex flex-col w-[${cells}ch] max-w-full border border-border rounded-lg bg-card text-foreground`;

/** The model picker: a searchable list, then a reasoning level for a model that takes one. */
export function PickerView({
  picker,
  signIn,
}: {
  readonly picker: Picker;
  /** Opens the sign-in for the provider entry `id`. */
  readonly signIn: (id: string) => void;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const narrow = useNarrow();
  const text = config.models;
  const state = useStore(picker.state, (s) => s);
  const { listing, pending, signedOut, recent } = state;
  // A stable list: the palette asks function sources again whenever the list changes.
  const sources = useMemo(
    () =>
      listing === undefined ? [] : pickerSources({ listing, signedOut, recent, config: text }),
    [listing, signedOut, recent, text],
  );
  if (state.stage === "notice") {
    return (
      <ModalOverlay isOpen onOpenChange={(next) => !next && picker.close()}>
        <Modal className={`bg-surface ${theme.radius.card}`}>
          <Dialog aria-label={text.pickerTitle} className="flex flex-col gap-1 p-2">
            <span className="text-danger">{state.notice}</span>
            <button
              className={`px-2 bg-raised text-ink ${theme.radius.control}`}
              onClick={() => picker.close()}
            >
              {text.closeButton}
            </button>
          </Dialog>
        </Modal>
      </ModalOverlay>
    );
  }
  if (state.stage === "destination" && pending !== undefined && state.from !== undefined) {
    const notice = fill(text.destinationNotice, {
      from: destinationName(state.from, state.accounts, text),
      to: destinationName(pending, state.accounts, text),
    });
    return (
      <ModalOverlay isOpen onOpenChange={(next) => !next && picker.declineDestination()}>
        <Modal className={`bg-surface ${theme.radius.card}`}>
          <Dialog aria-label={text.destinationTitle} className="flex flex-col gap-1 p-2">
            <span className="text-warning">{text.destinationTitle}</span>
            <span className="text-ink break-words">{notice}</span>
            <div className="flex flex-row gap-2">
              <button
                className={`px-2 bg-raised text-ink ${theme.radius.control}`}
                onClick={() => void picker.confirmDestination()}
              >
                {text.destinationConfirm}
              </button>
              <button
                className={`px-2 bg-raised text-ink ${theme.radius.control}`}
                onClick={() => picker.declineDestination()}
              >
                {text.destinationCancel}
              </button>
            </div>
          </Dialog>
        </Modal>
      </ModalOverlay>
    );
  }
  if (state.stage === "levels" && pending !== undefined) {
    return (
      <CommandPalette
        key="levels"
        isOpen
        closeOnAction={false}
        onOpenChange={(next) => !next && picker.close()}
        title={text.reasoningTitle}
        placeholder={text.reasoningPlaceholder}
        emptyLabel={text.emptyLabel}
        classes={LIST_CLASSES}
        sources={levelSources(pending, text)}
        onAction={(item) => void picker.chooseLevel(item.id)}
      />
    );
  }
  if (state.stage !== "models" || listing === undefined) return null;
  return (
    <CommandPalette
      key="models"
      isOpen
      closeOnAction={false}
      onOpenChange={(next) => !next && picker.close()}
      title={text.pickerTitle}
      placeholder={text.pickerPlaceholder}
      emptyLabel={text.emptyLabel}
      loadingLabel={text.loadingLabel}
      maxResults={text.maxResults}
      classes={{
        ...LIST_CLASSES,
        modal: modalClass(text.pickerWidth),
        // Narrow: the details sit under the name instead of in a column of their own.
        ...(narrow
          ? { item: (LIST_CLASSES.item ?? "").replace("flex-row items-center gap-2", "flex-col") }
          : {}),
        label: narrow ? "min-w-0 truncate" : "flex flex-row flex-1",
        description: narrow
          ? "min-w-0 truncate text-muted-foreground"
          : `shrink-0 w-[${text.detailsWidth}ch] overflow-hidden whitespace-nowrap text-ellipsis text-muted-foreground`,
      }}
      sources={sources}
      onAction={(item, source) => {
        if (source.id === "signin") {
          picker.close();
          signIn(item.id);
        } else if (source.id !== "unavailable") void picker.choose(item.id);
      }}
    />
  );
}
