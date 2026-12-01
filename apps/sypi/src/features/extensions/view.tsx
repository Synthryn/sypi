import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "sytui";
import type { InstalledExtension } from "../../runtime/extensions.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Extensions } from "./model.ts";
import { Btn, Button, Card, chipsFit, Field, Heading, Row } from "./kit.tsx";
import { BundleGrid, BundleOutcomeNote, BundleReviewSheet } from "./bundle-views.tsx";
import { missingPlugins, type Bundles } from "./bundles.ts";
import { graphemes } from "../../text/graphemes.ts";
import { SheetPage } from "../sheet-page.tsx";
import { Segmented } from "../../ui/list.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { px } from "../../ui/space.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { EmptyState } from "../ui.tsx";
import { ReviewSheet } from "./review.tsx";
import { DataDisclosure, PluginProfilePanel, UpdateProgress } from "./ops.tsx";
import type { PluginProfile } from "./profile.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { fill } from "../../text/template.ts";

function ExtensionCard({
  extensions,
  extension,
  confirming,
  purging,
  switching,
}: {
  readonly extensions: Extensions;
  readonly extension: InstalledExtension;
  readonly confirming: boolean;
  readonly purging: boolean;
  /** The runtime is turning this extension on or off. */
  readonly switching: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const { permissions } = extension;
  const { columns } = useRenderContext().viewport;
  const { page } = useMetrics();
  return (
    <Card roomy spaced>
      <div className="flex flex-col">
        <Row>
          <span className={`${theme.typography.strong} text-ink truncate min-w-0`}>
            {extension.name}
          </span>
          <Chip text={fill(labels.versionLabel, { version: extension.version })} />
          <Chip
            tone={extension.enabled ? "success" : "neutral"}
            text={extension.enabled ? labels.enabledLabel : labels.disabledLabel}
          />
        </Row>
        <span className="text-subtle break-words">{extension.description}</span>
        {extension.problem !== undefined && (
          <span className="text-warning break-words">{extension.problem}</span>
        )}
        {permissions.mode !== "inherit-profile" && permissions.capabilities.length > 0 ? (
          chipsFit(labels.permissionsLabel, permissions.capabilities, columns, page) ? (
            <Row>
              <span className="text-subtle">{labels.permissionsLabel}</span>
              {permissions.capabilities.map((capability) => (
                <Chip key={capability} text={capability} />
              ))}
            </Row>
          ) : (
            <span className="text-subtle break-words">
              {`${labels.permissionsLabel} ${permissions.capabilities.join(" · ")}`}
            </span>
          )
        ) : (
          <span className="text-subtle break-words">
            {permissions.mode === "inherit-profile"
              ? labels.inheritLabel
              : labels.noPermissionsLabel}
          </span>
        )}
      </div>
      {extension.update !== undefined && (
        <UpdateProgress
          extension={extension}
          progress={extension.update}
          onSettle={(mode) => void extensions.settleUpdate(extension.id, mode)}
        />
      )}
      {purging ? (
        <>
          {extension.data !== undefined && <DataDisclosure data={extension.data} />}
          <Row>
            <span className="text-warning">
              {fill(labels.removeQuestion, { name: extension.name })}
            </span>
            <Btn
              accent
              label={fill(config.extensionOps.confirmDelete, { mode: labels.settleMode })}
              onClick={() => void extensions.removeWithData(extension.id)}
            />
            <Btn label={labels.cancelLabel} onClick={extensions.cancelRemove} />
          </Row>
        </>
      ) : confirming ? (
        <Row>
          <span className="text-warning">
            {fill(labels.removeQuestion, { name: extension.name })}
          </span>
          <Button
            variant="destructive"
            size="compact"
            label={labels.removeYes}
            onPress={() => void extensions.remove(extension.id)}
          />
          <Btn
            label={config.extensionOps.removeDeleteLabel}
            onClick={() => void extensions.removeWithData(extension.id)}
          />
          <Btn label={labels.cancelLabel} onClick={extensions.cancelRemove} />
        </Row>
      ) : (
        <Row>
          <Btn
            disabled={switching}
            label={
              switching
                ? labels.pendingLabel
                : extension.enabled
                  ? labels.disableLabel
                  : labels.enableLabel
            }
            onClick={() => void extensions.setEnabled(extension.id, !extension.enabled)}
          />
          {extension.failed === true && extension.enabled && (
            <Btn
              disabled={switching}
              label={switching ? labels.pendingLabel : labels.restartLabel}
              onClick={() => void extensions.restart(extension.id)}
            />
          )}
          <Btn
            label={labels.updateLabel}
            onClick={() => void extensions.reviewUpdate(extension.id)}
          />
          <Button
            variant="secondary"
            icon="trash"
            size="compact"
            iconOnly
            label={labels.removeLabel}
            onPress={() => void extensions.remove(extension.id)}
          />
        </Row>
      )}
    </Card>
  );
}

/** The extension manager: installed cards, the catalog, a local-path field and the review step. */
export function ExtensionsManager({
  extensions,
  bundles,
  onClose,
  profile,
  views,
  autoFocus = false,
}: {
  readonly extensions: Extensions;
  /** The Bundles tab; absent when the runtime offers none. */
  readonly bundles?: Bundles | undefined;
  /** The plugin order and layout controls; absent when the runtime keeps no profile draft. */
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
  readonly onClose?: () => void;
  /** Focus the path field on open; the settings section leaves focus with the settings list. */
  readonly autoFocus?: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const state = useStore(extensions.state, (s) => s);
  const [tab, setTab] = useState<"extensions" | "bundles">("extensions");
  // The path field takes the focus when the manager opens, not when a tab is chosen again.
  const [chosen, setChosen] = useState(false);
  const onBundles = bundles !== undefined && tab === "bundles";
  useEffect(() => {
    void extensions.refresh();
    void bundles?.load();
  }, [extensions, bundles]);
  const { gap } = theme.spacing[config.density];
  const { page, minColumns } = useMetrics();
  const offers = state.offers.filter((o) => !state.installed.some((item) => item.id === o.id));
  const first = offers[0];
  const reviewPath = (): void =>
    void extensions.reviewTarget({ kind: "path", path: state.path.trim() });
  // After the path field in focus order, above everything on screen: whatever hands the focus back
  // when a page opens (the palette closing) lands on the first control, which must be the field.
  const tabStrip = bundles !== undefined && (
    <ManagerTabs
      bundles={bundles}
      tab={tab}
      onTab={(next) => {
        setChosen(true);
        setTab(next);
      }}
    />
  );
  return (
    <div
      className={`flex flex-col ${gap} ${onClose === undefined ? "px-2" : px(page)} py-1 ${theme.typography.body}`}
    >
      {onClose === undefined && (
        <span
          className={`order-first ${theme.typography.title} ${theme.typography.strong} text-ink`}
        >
          {labels.title}
        </span>
      )}
      {!onBundles && state.error !== undefined && (
        <span className="text-danger">{state.error}</span>
      )}
      {!onBundles && state.notice !== undefined && (
        <span className="text-success">{state.notice}</span>
      )}
      {!onBundles && (
        <>
          {state.reviewing && <span className="text-subtle">{labels.pendingLabel}</span>}
          {state.review !== undefined && (
            <ReviewSheet extensions={extensions} review={state.review} />
          )}
          <Row>
            <Field
              autoFocus={autoFocus && !chosen}
              placeholder={labels.pathPlaceholder}
              reserve={
                2 * page + 1 + Math.max(minColumns, graphemes(labels.reviewLabel).length + 4)
              }
              value={state.path}
              onChange={extensions.setPath}
              onSubmit={reviewPath}
            />
            <Button label={labels.reviewLabel} onPress={reviewPath} />
          </Row>
        </>
      )}
      {tabStrip}
      {onBundles && <BundlesPanel bundles={bundles} />}
      {!onBundles && (
        <>
          <Heading>{labels.installedHeading}</Heading>
          {state.installed.length === 0 && state.status !== "loading" && (
            <EmptyState
              title={labels.emptyLabel}
              text={labels.emptyHint}
              action={
                first === undefined
                  ? undefined
                  : {
                      label: fill(labels.emptyAction, { id: first.id }),
                      run: () => void extensions.reviewTarget({ kind: "catalog", id: first.id }),
                    }
              }
            />
          )}
          {state.installed.map((extension) => (
            <ExtensionCard
              key={extension.id}
              extensions={extensions}
              extension={extension}
              confirming={state.confirming === extension.id}
              purging={state.purging === extension.id}
              switching={state.switching === extension.id}
            />
          ))}
          {labels.showCatalog && offers.length > 0 && (
            <>
              <Heading>{labels.catalogHeading}</Heading>
              {offers.map((offer) => (
                <Card roomy key={offer.id}>
                  <Row>
                    <span className={`${theme.typography.strong} text-ink`}>{offer.id}</span>
                    <Chip text={fill(labels.versionLabel, { version: offer.version })} />
                    <div className="flex-1" />
                    <Btn
                      label={labels.catalogReviewLabel}
                      onClick={() =>
                        void extensions.reviewTarget({ kind: "catalog", id: offer.id })
                      }
                    />
                  </Row>
                  <span className="text-subtle break-words">{offer.description}</span>
                </Card>
              ))}
            </>
          )}
          {profile !== undefined && views !== undefined && (
            <PluginProfilePanel profile={profile} views={views} installed={state.installed} />
          )}
        </>
      )}
    </div>
  );
}

/** Extensions and Bundles; hidden while the runtime offers no bundle, so a plain manager has no tab to tap. */
function ManagerTabs({
  bundles,
  tab,
  onTab,
}: {
  readonly bundles: Bundles;
  readonly tab: "extensions" | "bundles";
  readonly onTab: (tab: "extensions" | "bundles") => void;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const offered = useStore(bundles.state, (s) => s.bundles.length > 0);
  if (!offered && tab === "extensions") return null;
  const ids = ["extensions", "bundles"] as const;
  // Tab reaches each segment; the arrows move between them as in any tab strip.
  const onKeyDown = (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    const next = ids[ids.indexOf(tab) + step];
    if (step === 0 || next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    onTab(next);
  };
  return (
    <div className="order-first flex flex-row" onKeyDown={onKeyDown}>
      <Segmented
        label={labels.title}
        value={tab}
        onChange={(id) => onTab(id as "extensions" | "bundles")}
        segments={ids.map((id) => ({
          id,
          label: config.onboarding.text[`${id}Tab`] ?? id,
        }))}
      />
    </div>
  );
}

function BundlesPanel({ bundles }: { readonly bundles: Bundles }): ReactElement {
  const { config } = useEnvironment();
  const text = config.onboarding.text;
  const { columns } = useRenderContext().viewport;
  const state = useStore(bundles.state, (s) => s);
  const count = missingPlugins(state, state.chosen).length;
  return (
    <>
      <span className="text-subtle break-words">{text["bundlesBody"]}</span>
      {state.outcome !== undefined && <BundleOutcomeNote outcome={state.outcome} />}
      {state.chosen.length > 0 && (
        <Row>
          <Button
            variant="primary"
            disabled={state.busy}
            label={fill(text["bundleReview"] ?? "", { count })}
            onPress={() => void bundles.reviewChosen()}
          />
        </Row>
      )}
      <BundleGrid bundles={bundles} available={columns - 8} removable />
      <BundleReviewSheet bundles={bundles} />
    </>
  );
}

/** The manager as a full-size sheet over the app, behind `extensions.open`. */
export function ExtensionsSheet({
  extensions,
  bundles,
  profile,
  views,
}: {
  readonly extensions: Extensions;
  readonly bundles?: Bundles | undefined;
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const open = useStore(extensions.state, (s) => s.open);
  if (!open) return null;
  return (
    <SheetPage
      label="Extensions"
      title={labels.title}
      closeLabel={labels.closeLabel}
      onClose={extensions.close}
    >
      <ExtensionsManager
        autoFocus
        extensions={extensions}
        bundles={bundles}
        profile={profile}
        views={views}
        onClose={extensions.close}
      />
    </SheetPage>
  );
}
