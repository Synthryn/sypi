import { useMemo, type ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { PaletteSheet } from "../palette/sheet.tsx";
import { destinationName, levelSources, PRESET_ROW, pickerSources } from "./model.ts";
import { windowSource } from "./window.ts";
import { TIER_CONTROLS } from "../../config/domains/model-tuning.ts";
import { ROLE_LABEL } from "../../config/domains/model-roles.ts";

import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { Picker } from "./picker.ts";
import { fill } from "../../text/template.ts";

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
  const text = config.models;
  const state = useStore(picker.state, (s) => s);
  const { listing, pending, signedOut, recent, marks } = state;
  const { roles, unbound } = config.modelRoles;
  const { modelPresets: presets } = config;
  // The tier of the model in use: only a provider that has one shows the control.
  const provider = listing?.models.find((model) => model.key === listing.current)?.provider;
  const control = TIER_CONTROLS.find((own) => own.provider === provider);
  const tierValue =
    control === undefined ? "unset" : (text.requestTuning[control.tuning] ?? "unset");
  const current = listing?.models.find((model) => model.key === listing.current);
  const modelTierValue =
    current === undefined ? undefined : text.requestTuning.modelTiers?.[current.model];
  const modelTier = useMemo(
    () =>
      current?.tiers === undefined || current.tiers.length === 0
        ? undefined
        : { entry: current, value: modelTierValue },
    [current, modelTierValue],
  );
  const savedWindow =
    current === undefined ? undefined : text.requestTuning.contextWindows?.[current.model];
  const windows = useMemo(() => {
    const source = current === undefined ? undefined : windowSource(current, savedWindow, text);
    return source === undefined ? [] : [source];
  }, [current, savedWindow, text]);
  // A stable list: the palette asks function sources again whenever the list changes.
  const sources = useMemo(
    () =>
      listing === undefined
        ? []
        : [
            ...windows,
            ...pickerSources({
              listing,
              signedOut,
              recent,
              config: text,
              marks,
              roles,
              unbound,
              icons: theme.icons,
              presets,
              ...(control === undefined ? {} : { tier: { control, value: tierValue } }),
              ...(modelTier === undefined ? {} : { modelTier }),
            }),
          ].filter(
            (source) =>
              state.role === undefined ||
              !["roles", "presets", "presetkeep", "tier", "modeltier", "modelwindow"].includes(
                source.id,
              ),
          ),
    [
      listing,
      signedOut,
      recent,
      text,
      marks,
      roles,
      unbound,
      state.role,
      theme.icons,
      presets,
      control,
      tierValue,
      modelTier,
      windows,
    ],
  );
  const switching =
    state.switching === undefined ? "" : fill(text.switching, { model: state.switching });
  if (state.stage === "loading") {
    return (
      <ModalSheet
        label={text.pickerTitle}
        title={
          state.role === undefined
            ? text.pickerTitle
            : fill(config.modelRoles.pickerTitle, { role: ROLE_LABEL[state.role] })
        }
        onClose={() => picker.close()}
        width={text.pickerWidth}
      >
        <span className="text-subtle">{text.loadingLabel}</span>
      </ModalSheet>
    );
  }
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
              testId="models-destination-cancel"
              variant="quiet"
              size="regular"
              iconOnly={false}
              onPress={() => picker.declineDestination()}
            />
            <Button
              label={text.destinationConfirm}
              testId="models-destination-confirm"
              variant="primary"
              size="regular"
              iconOnly={false}
              autoFocus
              onPress={() => void picker.confirmDestination()}
            />
          </>
        }
      >
        <span className="text-subtle break-words">{notice}</span>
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
        hints={switching}
        onAction={(item) => void picker.chooseLevel(item.id)}
      />
    );
  }
  if (state.stage !== "models" || listing === undefined) return null;
  return (
    <PaletteSheet
      key={`models:${state.role ?? ""}`}
      closeOnAction={false}
      initialQuery={state.query}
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
      hints={
        switching !== ""
          ? switching
          : listing.models.length > text.maxResults
            ? fill(text.moreHint, { count: listing.models.length - text.maxResults })
            : ""
      }
      onAction={(item, source) => {
        if (source.id === "roles") void picker.open(item.id as ModelRole);
        else if (source.id === "modeltier" && current !== undefined)
          void picker.cycleModelTier(current, modelTierValue);
        else if (source.id === "modelwindow" && current !== undefined)
          void picker.chooseContextWindow(current, Number(item.id));
        else if (source.id === "tier" && control !== undefined)
          void picker.cycleTier(control, tierValue);
        else if (source.id === "presets" || source.id === "presetkeep") {
          if (item.id.startsWith(PRESET_ROW.use)) {
            void picker.applyPreset(item.id.slice(PRESET_ROW.use.length));
          } else if (item.id.startsWith(PRESET_ROW.save))
            void picker.savePreset(item.id.slice(PRESET_ROW.save.length));
          else picker.deletePreset(item.id.slice(PRESET_ROW.remove.length));
        } else if (source.id === "signin") {
          picker.close();
          signIn(item.id);
        } else if (source.id !== "unavailable") void picker.choose(item.id);
      }}
    />
  );
}
