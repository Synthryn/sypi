import { useMemo, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import { useStore } from "../../state/store.ts";
import { useUiMode } from "../../slots/slot.tsx";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { EffortRow } from "./effort-row.tsx";
import { ErrorState, Loading, Skeleton } from "../../ui/feedback.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { paletteBodyRows, type PaletteSource } from "../palette/results.ts";
import { PaletteSheet } from "../palette/sheet.tsx";
import { destinationName, levelSources, pickerSources } from "./model.ts";
import { catalogHintShown, defaultOnlyProviders } from "./catalog-hint.ts";
import { PRESET_ROW } from "./preset-rows.ts";
import { KeyHints, parseHints } from "../key-hints.tsx";
import { matchesChord } from "../composer/model.ts";
import { windowSource } from "./window.ts";
import { zenTags } from "./zen-tags.ts";
import { TIER_CONTROLS } from "../../config/domains/model-tuning.ts";
import { ROLE_LABEL } from "../../config/domains/model-roles.ts";

import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { Picker } from "./picker.ts";
import type { ActionResult } from "../../actions/registry.ts";
import { fill } from "../../text/template.ts";

/** The model picker: a searchable list, then a reasoning level for a model that takes one. */
export function PickerView({
  picker,
  signIn,
  said,
}: {
  readonly picker: Picker;
  /** Opens the sign-in for the provider entry `id`. */
  readonly signIn: (id: string) => void;
  /** Tells the user what a picker key did (turning the catalogs on). */
  readonly said: (result: ActionResult) => void;
}): ReactElement | null {
  const { config, theme } = useEnvironment();
  const mode = useUiMode();
  const minimal = mode === "minimal";
  const full = mode === "full";
  const zen = mode === "zen";
  const { models, minimalOverlays } = config;
  const text = useMemo(
    () =>
      minimal
        ? {
            ...models,
            pickerWidth: minimalOverlays.pickerWidth,
            pickerRows: minimalOverlays.pickerRows,
          }
        : models,
    [minimal, models, minimalOverlays],
  );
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
            // Zen lists the effort as the mock does: the first row, its value between arrows at the end.
            ...(zen && state.role === undefined
              ? [
                  {
                    id: "effort",
                    rowPrefix: "model-effort",
                    title: text.effortLabel,
                    items: [
                      {
                        id: "effort",
                        label: text.effortRowLabel,
                        shortcut: fill(text.effortValue, { value: text.effortDefault }),
                      },
                    ],
                  } satisfies PaletteSource,
                ]
              : []),
            ...windows,
            ...zenTags(
              zen,
              text,
              pickerSources({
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
            ),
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
      zen,
      theme.icons,
      presets,
      control,
      tierValue,
      modelTier,
      windows,
    ],
  );
  const catalogs = catalogHintShown(text);
  const onlyDefault = listing === undefined ? [] : defaultOnlyProviders(listing.models);
  const effort = state.role === undefined && !zen;
  const effortValue = text.effortDefault;
  const footer =
    effort || catalogs || onlyDefault.length > 0 ? (
      <div
        className={`flex flex-col ${zen ? "" : full ? "-mx-col-2" : "gap-1"}`}
        data-testid="models-footer"
      >
        {effort && (
          <div className={full ? "border-t border-hair px-col-2" : ""}>
            <EffortRow
              title={text.effortLabel}
              hint={text.effortHint}
              value={effortValue}
              onPress={() => {
                const saved = picker.cycleEffort(effortValue);
                if (!saved.ok) said(saved);
              }}
            />
          </div>
        )}
        {/* The explanation of a provider with one unlisted model outlives the dismissal of the catalog hint. */}
        <div
          className={`flex flex-col ${zen ? "pt-row-1 max-w-[76ch]" : full ? `gap-1 px-col-2 ${catalogs || onlyDefault.length > 0 ? "border-t border-hair" : ""}` : "gap-1 px-2 pt-1"}`}
          data-testid="models-catalog-hint"
        >
          {onlyDefault.length > 0 && (
            <span
              className={`text-subtle break-words ${theme.typography.footnote}`}
              data-testid="models-default-only"
            >
              {fill(text.defaultOnlyHint, { providers: onlyDefault.join(", ") })}
            </span>
          )}
          {catalogs && (
            <>
              <span
                className={`text-subtle break-words ${theme.typography.footnote}`}
                data-testid="models-catalog-text"
              >
                {text.catalogHint}
              </span>
              {zen ? (
                <span className={`text-subtle ${theme.typography.footnote}`}>
                  {text.catalogHintKeys}
                </span>
              ) : (
                <KeyHints hints={text.catalogHintKeys} inset={8} />
              )}
            </>
          )}
        </div>
      </div>
    ) : undefined;
  const { columns, rows } = useRenderContext().viewport;
  const bodyRows = paletteBodyRows(rows);
  const across = zen ? 76 : Math.max(10, Math.min(text.pickerWidth, columns - 2) - 9);
  const lines = (words: string): number => Math.ceil(words.length / across);
  // The note lines, plus the blank row before them; the box's own padding and the catalog keys line are not in zen.
  const pad = zen || full ? 0 : 1;
  const footerRows =
    footer === undefined
      ? 0
      : 1 +
        (effort ? 5 : 0) +
        (onlyDefault.length > 0
          ? lines(fill(text.defaultOnlyHint, { providers: onlyDefault.join(", ") })) + pad
          : 0) +
        (catalogs ? lines(text.catalogHint) + 1 + pad : 0);
  const onKey = (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
  }): boolean => {
    if (!catalogs) return false;
    const [turnOn, hide] = parseHints(text.catalogHintKeys).map(([key]) => key);
    if (turnOn !== undefined && matchesChord(event, turnOn))
      void picker.turnOnCatalogs().then(said);
    else if (hide !== undefined && matchesChord(event, hide)) picker.dismissCatalogHint();
    else return false;
    return true;
  };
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
        height={bodyRows}
      >
        <div className="flex flex-col gap-1" data-testid="models-loading">
          <Loading label={text.loadingLabel} testId="models-loading-indicator" />
          <Skeleton rows={5} testId="models-loading-skeleton" />
        </div>
      </ModalSheet>
    );
  }
  if (state.stage === "notice") {
    return (
      <ModalSheet
        label={text.pickerTitle}
        title={text.pickerTitle}
        onClose={() => picker.close()}
        width={text.pickerWidth}
        height={bodyRows}
      >
        <ErrorState
          title={text.pickerTitle}
          detail={state.notice}
          onRetry={() => void picker.open(state.role, state.query)}
          testId="models-error-state"
        />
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
      hint={text.pickerHint}
      emptyLabel={text.emptyLabel}
      maxResults={text.maxResults}
      width={text.pickerWidth}
      bodyRows={text.pickerRows}
      detailsWidth={text.detailsWidth}
      icons={false}
      spaced={mode === "full"}
      sources={sources}
      hints={switching}
      {...(footer === undefined ? {} : { footer })}
      footerRows={footerRows}
      onKey={onKey}
      onAction={(item, source) => {
        if (source.id === "effort") {
          const saved = picker.cycleEffort(text.effortDefault);
          if (!saved.ok) said(saved);
        } else if (source.id === "roles") void picker.open(item.id as ModelRole);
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
        } else if (source.id === "unavailable") void picker.retry(item.id);
        else void picker.choose(item.id);
      }}
    />
  );
}
