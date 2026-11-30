import { useMemo, type ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { PaletteSheet } from "../palette/sheet.tsx";
import { destinationName, levelSources, pickerSources } from "./model.ts";
import { fill } from "../session-commands/model.ts";
import { ROLE_LABEL } from "../../config/domains/model-roles.ts";

import type { Picker } from "./picker.ts";

/** The model picker: a searchable list, then a reasoning level for a model that takes one. */
export function PickerView({
  picker,
  signIn,
}: {
  readonly picker: Picker;
  /** Opens the sign-in for the provider entry `id`. */
  readonly signIn: (id: string) => void;
}): ReactElement | null {
  const { config } = useEnvironment();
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
      <ModalSheet
        label={text.pickerTitle}
        title={text.pickerTitle}
        onClose={() => picker.close()}
        width={60}
      >
        <span className="text-danger break-words">{state.notice}</span>
      </ModalSheet>
    );
  }
  if (state.stage === "destination" && pending !== undefined && state.from !== undefined) {
    const notice = fill(text.destinationNotice, {
      from: destinationName(state.from, state.accounts, text),
      to: destinationName(pending, state.accounts, text),
    });
    return (
      <ModalSheet
        label={text.destinationTitle}
        title={text.destinationTitle}
        onClose={() => picker.declineDestination()}
        width={60}
        footer={
          <>
            <Button
              label={text.destinationCancel}
              variant="quiet"
              iconOnly={false}
              onPress={() => picker.declineDestination()}
            />
            <Button
              label={text.destinationConfirm}
              variant="primary"
              iconOnly={false}
              onPress={() => void picker.confirmDestination()}
            />
          </>
        }
      >
        <span className="text-ink break-words">{notice}</span>
      </ModalSheet>
    );
  }
  if (state.stage === "levels" && pending !== undefined) {
    return (
      <PaletteSheet
        key="levels"
        closeOnAction={false}
        onClose={() => picker.close()}
        title={text.reasoningTitle}
        placeholder={text.reasoningPlaceholder}
        emptyLabel={text.emptyLabel}
        width={text.pickerWidth}
        sources={levelSources(pending, text)}
        onAction={(item) => void picker.chooseLevel(item.id)}
      />
    );
  }
  if (state.stage !== "models" || listing === undefined) return null;
  return (
    <PaletteSheet
      key="models"
      closeOnAction={false}
      onClose={() => picker.close()}
      title={
        state.role === undefined
          ? text.pickerTitle
          : fill(config.modelRoles.pickerTitle, { role: ROLE_LABEL[state.role] })
      }
      placeholder={text.pickerPlaceholder}
      emptyLabel={text.emptyLabel}
      maxResults={text.maxResults}
      width={text.pickerWidth}
      detailsWidth={text.detailsWidth}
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
