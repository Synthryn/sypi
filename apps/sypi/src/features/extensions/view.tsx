import { useContext, useEffect, useRef, useState, type ReactElement } from "react";
import type { DirectHandle } from "sytui";
import type { InstalledExtension } from "../../runtime/extensions.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import type { Extensions } from "./model.ts";
import { Button } from "../../ui/button.tsx";
import { Btn, Card, Field, Heading, Row } from "./kit.tsx";
import type { Bundles } from "./bundles.ts";
import { graphemes } from "../../text/graphemes.ts";
import { SheetPage } from "../sheet-page.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { px } from "../../ui/space.ts";
import { Chip } from "../../ui/surfaces.tsx";
import { EmptyState } from "../ui.tsx";
import { Reveal } from "../../ui/page-focus.ts";
import { InstalledDetails, ReviewSheet } from "./review.tsx";
import { DataDisclosure, PluginProfilePanel, UpdateProgress } from "./ops.tsx";
import type { PluginProfile } from "./profile.ts";
import type { PluginViews } from "../../runtime/plugin-views.ts";
import { fill } from "../../text/template.ts";
import { ResourceLine, type Usage } from "./resources.tsx";
import { BundleActions } from "./bundle-views.tsx";
import { BundlesPanel, ManagerTabs } from "./manager-tabs.tsx";
import { SourcesPanel } from "./sources-view.tsx";
import type { Sources } from "./sources.ts";

function ExtensionCard({
  extensions,
  extension,
  confirming,
  purging,
  switching,
  usage,
  fresh,
}: {
  readonly extensions: Extensions;
  readonly extension: InstalledExtension;
  readonly confirming: boolean;
  readonly purging: boolean;
  /** The runtime is turning this extension on or off. */
  readonly switching: boolean;
  /** Its reading, as the manager has it. */
  readonly usage: Usage;
  /** Just installed: the page scrolls to it. */
  readonly fresh: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const [open, setOpen] = useState(false);
  const reveal = useContext(Reveal);
  const node = useRef<DirectHandle>(null);
  useEffect(() => {
    if (fresh && node.current !== null) reveal(node.current);
  }, [fresh, reveal]);
  return (
    <div ref={node}>
      <Card>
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
          <ResourceLine usage={usage} />
          {extension.problem !== undefined && (
            <span className="text-warning break-words">{extension.problem}</span>
          )}
        </div>
        {open && <InstalledDetails details={extension} />}
        {/* A settled update with nothing to report would only repeat "up to date" on every card. */}
        {extension.update !== undefined &&
          (extension.update.state !== "done" || extension.update.reason !== undefined) && (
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
                testId={`extension-purge-${extension.id}`}
                label={fill(config.extensionOps.confirmDelete, { mode: labels.settleMode })}
                onClick={() => void extensions.removeWithData(extension.id)}
              />
              <Btn
                testId={`extension-cancel-${extension.id}`}
                label={labels.cancelLabel}
                onClick={extensions.cancelRemove}
              />
            </Row>
          </>
        ) : confirming ? (
          <Row>
            <span className="text-warning">
              {fill(labels.removeQuestion, { name: extension.name })}
            </span>
            <Button
              testId={`extension-remove-yes-${extension.id}`}
              variant="destructive"
              size="compact"
              label={labels.removeYes}
              onPress={() => void extensions.remove(extension.id)}
            />
            <Btn
              testId={`extension-remove-data-${extension.id}`}
              label={config.extensionOps.removeDeleteLabel}
              onClick={() => void extensions.removeWithData(extension.id)}
            />
            <Btn
              testId={`extension-cancel-${extension.id}`}
              label={labels.cancelLabel}
              onClick={extensions.cancelRemove}
            />
          </Row>
        ) : (
          <Row>
            <Btn
              testId={`extension-toggle-${extension.id}`}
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
                testId={`extension-restart-${extension.id}`}
                disabled={switching}
                label={switching ? labels.pendingLabel : labels.restartLabel}
                onClick={() => void extensions.restart(extension.id)}
              />
            )}
            <Btn
              testId={`extension-info-${extension.id}`}
              label={open ? labels.hideDetailsLabel : labels.detailsLabel}
              onClick={() => setOpen(!open)}
            />
            <Btn
              testId={`extension-update-${extension.id}`}
              label={labels.updateLabel}
              onClick={() => void extensions.reviewUpdate(extension.id)}
            />
            <Button
              testId={`extension-remove-${extension.id}`}
              variant="secondary"
              icon="trash"
              size="compact"
              iconOnly={false}
              label={labels.removeLabel}
              onPress={() => void extensions.remove(extension.id)}
            />
          </Row>
        )}
      </Card>
    </div>
  );
}

type ManagerTab = "extensions" | "bundles";

/** The extension manager: installed cards, the catalog, a local-path field and the review step. */
export function ExtensionsManager({
  extensions,
  bundles,
  onClose,
  profile,
  views,
  sources,
  autoFocus = false,
  tab: shownTab,
  onTab,
}: {
  readonly extensions: Extensions;
  /** The tab shown, when the caller keeps it (a sheet remounts its page on a resize); else the manager does. */
  readonly tab?: ManagerTab;
  readonly onTab?: (tab: ManagerTab) => void;
  /** The Bundles tab; absent when the runtime offers none. */
  readonly bundles?: Bundles | undefined;
  /** The plugin order and layout controls; absent when the runtime keeps no profile draft. */
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
  readonly sources?: Sources | undefined;
  readonly onClose?: () => void;
  /** Focus the path field on open; the settings section leaves focus with the settings list. */
  readonly autoFocus?: boolean;
}): ReactElement {
  const { config, theme } = useEnvironment();
  const labels = config.extensions;
  const state = useStore(extensions.state, (s) => s);
  const [ownTab, setOwnTab] = useState<ManagerTab>("extensions");
  const tab = shownTab ?? ownTab;
  const setTab = onTab ?? setOwnTab;
  // The path field takes the focus when the manager opens, not when a tab is chosen again.
  const [chosen, setChosen] = useState(false);
  const onBundles = bundles !== undefined && tab === "bundles";
  useEffect(() => {
    void extensions.refresh();
    void bundles?.load();
  }, [extensions, bundles]);
  useEffect(() => extensions.watchResources(), [extensions]);
  const { gap } = theme.spacing[config.density];
  const { page, minColumns } = useMetrics();
  // The card of a package that appears after the page opened is the one the person just installed.
  const seen = useRef<ReadonlySet<string> | undefined>(undefined);
  const [fresh, setFresh] = useState<string>();
  useEffect(() => {
    const now = new Set(state.installed.map((item) => item.id));
    const added = [...now].filter((id) => seen.current?.has(id) === false);
    if (added.length > 0) setFresh(added[added.length - 1]);
    if (state.installed.length > 0 || state.status !== "loading") seen.current = now;
  }, [state.installed, state.status]);
  const offers = state.offers.filter((o) => !state.installed.some((item) => item.id === o.id));
  const first = offers[0];
  const reviewPath = (): void =>
    void extensions.reviewTarget({ kind: "path", path: state.path.trim() });
  // After the path field in focus order, above everything: the focus handed back when a page opens lands on the field.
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
      className={`flex flex-col ${gap} ${onClose === undefined ? "" : px(page)} py-1 ${theme.typography.body}`}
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
              testId="extensions-path"
              autoFocus={autoFocus && !chosen}
              placeholder={labels.pathPlaceholder}
              reserve={
                2 * page + 1 + Math.max(minColumns, graphemes(labels.reviewLabel).length + 4)
              }
              value={state.path}
              onChange={extensions.setPath}
              onSubmit={reviewPath}
            />
            <Button
              testId="extensions-review"
              size="compact"
              label={labels.reviewLabel}
              onPress={reviewPath}
            />
          </Row>
        </>
      )}
      {tabStrip}
      {onBundles && <BundlesPanel bundles={bundles} inline={onClose === undefined} />}
      {!onBundles && (
        <>
          <Heading>{labels.installedHeading}</Heading>
          {state.installed.length === 0 && state.status !== "loading" && (
            <EmptyState
              title={labels.emptyLabel}
              text={labels.emptyHint}
              focusAction={false} // it mounts when the catalog arrives, after the path field has the focus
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
              usage={state.resources === undefined ? null : state.resources[extension.id]}
              fresh={fresh === extension.id}
            />
          ))}
          {labels.showCatalog && offers.length > 0 && (
            <>
              <Heading>{labels.catalogHeading}</Heading>
              {offers.map((offer) => (
                <Card key={offer.id}>
                  <Row>
                    <span className={`${theme.typography.strong} text-ink`}>{offer.id}</span>
                    <Chip text={fill(labels.versionLabel, { version: offer.version })} />
                    <div className="flex-1" />
                    <Btn
                      testId={`extension-review-${offer.id}`}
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
          {sources !== undefined && <SourcesPanel sources={sources} />}
          {profile !== undefined && views !== undefined && (
            <PluginProfilePanel profile={profile} views={views} installed={state.installed} />
          )}
        </>
      )}
    </div>
  );
}

/** The manager as a full-size sheet over the app, behind `extensions.open`. */
export function ExtensionsSheet({
  extensions,
  bundles,
  profile,
  views,
  sources,
}: {
  readonly extensions: Extensions;
  readonly bundles?: Bundles | undefined;
  readonly profile?: PluginProfile | undefined;
  readonly views?: PluginViews | undefined;
  readonly sources?: Sources | undefined;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const open = useStore(extensions.state, (s) => s.open);
  const [tab, setTab] = useState<ManagerTab>("extensions");
  useEffect(() => {
    if (!open) setTab("extensions");
  }, [open]);
  if (!open) return null;
  const onBundles = bundles !== undefined && tab === "bundles";
  return (
    <SheetPage
      label="Extensions"
      title={labels.title}
      closeLabel={labels.closeLabel}
      // Esc inside the combined review goes back to the bundle list, not out of the page.
      onClose={() =>
        bundles?.state.get().review === undefined ? extensions.close() : bundles.cancelReview()
      }
      footer={onBundles ? <BundleActions bundles={bundles} /> : undefined}
    >
      <ExtensionsManager
        autoFocus
        tab={tab}
        onTab={setTab}
        extensions={extensions}
        bundles={bundles}
        profile={profile}
        views={views}
        sources={sources}
        onClose={extensions.close}
      />
    </SheetPage>
  );
}
